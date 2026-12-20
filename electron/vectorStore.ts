import { randomUUID } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { ModelRef, ProviderProfile, VectorAttachment, VectorChat, VectorChatSummary, VectorMessage } from './vectorTypes'
import type { ManagedGguf } from './llamaRuntime'

interface StoredMessage extends Omit<VectorMessage, 'attachments'> {
  attachments: VectorAttachment[]
}
type StoredProfile = Omit<ProviderProfile, 'keys'>
type ChatInfo = Omit<VectorChat, 'messages' | 'revisions'>

const publicMessage = (message: StoredMessage): VectorMessage => ({
  ...message, attachments: message.attachments.map(({ name, type }) => ({ name, type })),
})

export class VectorStore {
  private readonly db: DatabaseSync

  constructor(dir: string) {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    this.db = new DatabaseSync(join(dir, 'workspace.sqlite'))
    this.db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000')
    try {
      const version = Number(this.db.prepare('PRAGMA user_version').get()?.user_version)
      if (version > 1) throw new Error('This workspace requires a newer version of DZA Vector.')
      if (version === 0) this.transaction(() => {
        this.db.exec(`
          CREATE TABLE profiles (id TEXT PRIMARY KEY, data TEXT NOT NULL);
          CREATE TABLE credentials (
            id TEXT PRIMARY KEY, profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
            scope TEXT NOT NULL, label TEXT NOT NULL, secret BLOB NOT NULL
          );
          CREATE TABLE preferences (key TEXT PRIMARY KEY, data TEXT NOT NULL);
          CREATE TABLE conversations (id TEXT PRIMARY KEY, updated INTEGER NOT NULL, data TEXT NOT NULL);
          CREATE TABLE messages (
            id TEXT PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
            position INTEGER NOT NULL, text TEXT NOT NULL, data TEXT NOT NULL,
            UNIQUE(chat_id, position)
          );
          CREATE TABLE revisions (
            id INTEGER PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
            saved_at INTEGER NOT NULL, data TEXT NOT NULL
          );
          PRAGMA user_version=1;
        `)
      })
      this.db.prepare(`UPDATE messages SET data=json_set(data, '$.status', 'interrupted')
        WHERE json_extract(data, '$.status') = 'generating'`).run()
    } catch (error) {
      this.db.close()
      throw error
    }
  }

  transaction<T>(callback: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const value = callback()
      this.db.exec('COMMIT')
      return value
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  close(): void { this.db.close() }

  private profileKeys(profile: StoredProfile): ProviderProfile['keys'] {
    return this.db.prepare('SELECT id, label FROM credentials WHERE profile_id=? AND scope=? ORDER BY rowid')
      .all(profile.id, profile.baseUrl) as unknown as ProviderProfile['keys']
  }

  profiles(): ProviderProfile[] {
    return this.db.prepare('SELECT data FROM profiles ORDER BY rowid').all().map((row) => {
      const profile = JSON.parse(String(row.data)) as StoredProfile
      return { ...profile, keys: this.profileKeys(profile) }
    })
  }

  profile(id: string): ProviderProfile | undefined {
    const row = this.db.prepare('SELECT data FROM profiles WHERE id=?').get(id)
    if (!row) return undefined
    const profile = JSON.parse(String(row.data)) as StoredProfile
    return { ...profile, keys: this.profileKeys(profile) }
  }

  saveProfile(profile: StoredProfile): void {
    const { id, name, kind, baseUrl, models, keyId } = profile
    this.db.prepare('INSERT INTO profiles VALUES (?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data')
      .run(id, JSON.stringify({ id, name, kind, baseUrl, models, keyId }))
  }

  deleteProfile(id: string): void {
    this.transaction(() => {
      this.db.prepare('DELETE FROM profiles WHERE id=?').run(id)
      for (const workspace of ['chat', 'agents', 'desktop'] as const) {
        if (this.defaultModel(workspace)?.providerId === id) this.setDefaultModel(undefined, workspace)
      }
    })
  }

  addKey(profile: ProviderProfile, label: string, secret: Buffer): void {
    const id = randomUUID()
    this.transaction(() => {
      this.db.prepare('INSERT INTO credentials VALUES (?,?,?,?,?)').run(id, profile.id, profile.baseUrl, label, secret)
      this.saveProfile({ ...profile, keyId: id })
    })
  }

  deleteKey(profile: ProviderProfile, id: string): void {
    this.transaction(() => {
      this.db.prepare('DELETE FROM credentials WHERE profile_id=? AND id=?').run(profile.id, id)
      if (profile.keyId === id) this.saveProfile({ ...profile, keyId: this.profileKeys(profile)[0]?.id })
    })
  }

  key(profile: ProviderProfile): Buffer | undefined {
    if (!profile.keyId) return undefined
    const row = this.db.prepare('SELECT secret FROM credentials WHERE profile_id=? AND scope=? AND id=?')
      .get(profile.id, profile.baseUrl, profile.keyId)
    return row?.secret instanceof Uint8Array ? Buffer.from(row.secret) : undefined
  }

  defaultModel(workspace: 'chat' | 'agents' | 'desktop' = 'chat'): ModelRef | undefined {
    const row = this.db.prepare('SELECT data FROM preferences WHERE key=?').get(`${workspace}-model`)
    return row ? JSON.parse(String(row.data)) as ModelRef : undefined
  }

  setDefaultModel(ref: ModelRef | undefined, workspace: 'chat' | 'agents' | 'desktop' = 'chat'): void {
    const key = `${workspace}-model`
    if (ref) this.db.prepare('INSERT OR REPLACE INTO preferences VALUES (?,?)').run(key, JSON.stringify(ref))
    else this.db.prepare('DELETE FROM preferences WHERE key=?').run(key)
  }

  managedModels(): ManagedGguf[] {
    const row = this.db.prepare("SELECT data FROM preferences WHERE key='managed-gguf'").get()
    return row ? JSON.parse(String(row.data)) as ManagedGguf[] : []
  }

  saveManagedModels(models: ManagedGguf[]): void {
    this.db.prepare("INSERT OR REPLACE INTO preferences VALUES ('managed-gguf',?)").run(JSON.stringify(models))
  }

  chatList(query: string): VectorChatSummary[] {
    const search = query.trim().slice(0, 240)
    const rows = this.db.prepare(`SELECT data FROM conversations AS c
      WHERE ?='' OR instr(lower(json_extract(c.data, '$.title')), lower(?)) > 0
       OR EXISTS (SELECT 1 FROM messages AS m WHERE m.chat_id=c.id AND instr(lower(m.text), lower(?)) > 0)
      ORDER BY updated DESC LIMIT 500`).all(search, search, search)
    return rows.map((row) => {
      const { id, title, updated } = JSON.parse(String(row.data)) as ChatInfo
      return { id, title, updated }
    })
  }

  chatInfo(id: string): ChatInfo | undefined {
    const row = this.db.prepare('SELECT data FROM conversations WHERE id=?').get(id)
    return row ? JSON.parse(String(row.data)) as ChatInfo : undefined
  }

  messages(id: string): StoredMessage[] {
    return this.db.prepare('SELECT data FROM messages WHERE chat_id=? ORDER BY position').all(id)
      .map((row) => JSON.parse(String(row.data)) as StoredMessage)
  }

  chat(id: string): VectorChat | undefined {
    const info = this.chatInfo(id)
    if (!info) return undefined
    const revisions = this.db.prepare('SELECT saved_at, data FROM revisions WHERE chat_id=? ORDER BY id DESC').all(id)
      .map((row) => ({ savedAt: Number(row.saved_at), messages: JSON.parse(String(row.data)) as VectorMessage[] }))
    return { ...info, messages: this.messages(id).map(publicMessage), revisions }
  }

  saveChat(info: ChatInfo): void {
    this.db.prepare('INSERT INTO conversations VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET updated=excluded.updated, data=excluded.data')
      .run(info.id, info.updated, JSON.stringify(info))
  }

  deleteChat(id: string): void { this.db.prepare('DELETE FROM conversations WHERE id=?').run(id) }

  saveMessage(chatId: string, position: number, message: StoredMessage): void {
    this.db.prepare('INSERT INTO messages VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET text=excluded.text, data=excluded.data')
      .run(message.id, chatId, position, message.text, JSON.stringify(message))
  }

  branch(chatId: string, position: number, previous: StoredMessage[]): void {
    this.db.prepare('INSERT INTO revisions(chat_id, saved_at, data) VALUES (?,?,?)')
      .run(chatId, Date.now(), JSON.stringify(previous.map(publicMessage)))
    this.db.prepare('DELETE FROM messages WHERE chat_id=? AND position>=?').run(chatId, position)
  }
}
