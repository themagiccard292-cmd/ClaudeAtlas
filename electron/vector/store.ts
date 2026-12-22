import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { ModelRef, ProviderProfile, Section, UsageRow, VectorAttachment, VectorChat, VectorChatSummary, VectorMessage, VectorUsage } from './types'
import { VectorError } from './http'

export interface StoredMessage extends Omit<VectorMessage, 'attachments'> { attachments: VectorAttachment[] }
type StoredProfile = Omit<ProviderProfile, 'keys'>
type ChatInfo = Omit<VectorChat, 'messages' | 'revisions'>
export const SECTIONS: Section[] = ['chat', 'agents', 'desktop']

const shown = (m: StoredMessage): VectorMessage => ({ ...m, attachments: m.attachments.map(({ name, type }) => ({ name, type })) })

/**
 * Providers, encrypted keys, chats and the model library, in one SQLite file.
 * The tables are the ones the 4.1 beta created (schema 1), so its file opens as it is; `usage` is an addition the beta ignores.
 */
export class VectorStore {
  private readonly db: DatabaseSync

  static exists(dir: string): boolean { return existsSync(join(dir, 'workspace.sqlite')) }

  constructor(dir: string) {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    this.db = new DatabaseSync(join(dir, 'workspace.sqlite'))
    try {
      this.db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000')
      const version = Number(this.db.prepare('PRAGMA user_version').get()?.user_version)
      if (version > 1) throw new VectorError('Your chats were saved by a newer version of DZA Vector. Update the app to open them.')
      this.transaction(() => {
        if (version === 0) this.db.exec(`
          CREATE TABLE profiles (id TEXT PRIMARY KEY, data TEXT NOT NULL);
          CREATE TABLE credentials (id TEXT PRIMARY KEY, profile_id TEXT NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
            scope TEXT NOT NULL, label TEXT NOT NULL, secret BLOB NOT NULL);
          CREATE TABLE preferences (key TEXT PRIMARY KEY, data TEXT NOT NULL);
          CREATE TABLE conversations (id TEXT PRIMARY KEY, updated INTEGER NOT NULL, data TEXT NOT NULL);
          CREATE TABLE messages (id TEXT PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
            position INTEGER NOT NULL, text TEXT NOT NULL, data TEXT NOT NULL, UNIQUE(chat_id, position));
          CREATE TABLE revisions (id INTEGER PRIMARY KEY, chat_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
            saved_at INTEGER NOT NULL, data TEXT NOT NULL);
          PRAGMA user_version=1;`)
        this.db.exec(`CREATE TABLE IF NOT EXISTS usage (month TEXT NOT NULL, provider_id TEXT NOT NULL, provider TEXT NOT NULL, model_id TEXT NOT NULL,
          requests INTEGER NOT NULL, input INTEGER NOT NULL, output INTEGER NOT NULL, cost REAL NOT NULL, unpriced INTEGER NOT NULL,
          PRIMARY KEY (month, provider_id, model_id))`)
      })
      this.db.prepare(`UPDATE messages SET data=json_set(data, '$.status', 'interrupted') WHERE json_extract(data, '$.status') = 'generating'`).run()
    } catch (error) {
      this.db.close()
      throw error
    }
  }

  transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const value = fn()
      this.db.exec('COMMIT')
      return value
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }
  close(): void { this.db.close() }

  // ---------------------------------------------------------------- providers and keys
  private withKeys(data: unknown): ProviderProfile {
    const p = JSON.parse(String(data)) as StoredProfile
    // a key only ever belongs to the address it was entered for (`scope`): editing the address must not send it elsewhere
    return { ...p, keys: this.db.prepare('SELECT id, label FROM credentials WHERE profile_id=? AND scope=? ORDER BY rowid').all(p.id, p.baseUrl) as unknown as ProviderProfile['keys'] }
  }
  profiles(): ProviderProfile[] { return this.db.prepare('SELECT data FROM profiles ORDER BY rowid').all().map((r) => this.withKeys(r.data)) }
  profile(id: string): ProviderProfile | undefined {
    const row = this.db.prepare('SELECT data FROM profiles WHERE id=?').get(id)
    return row && this.withKeys(row.data)
  }
  saveProfile({ id, name, kind, baseUrl, models, keyId }: StoredProfile): void {
    this.db.prepare('INSERT INTO profiles VALUES (?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data').run(id, JSON.stringify({ id, name, kind, baseUrl, models, keyId }))
  }
  deleteProfile(id: string): void {
    this.transaction(() => {
      this.db.prepare('DELETE FROM profiles WHERE id=?').run(id)
      for (const s of SECTIONS) if (this.defaultModel(s)?.providerId === id) this.setDefaultModel(undefined, s)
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
      if (profile.keyId === id) this.saveProfile({ ...profile, keyId: profile.keys.find((k) => k.id !== id)?.id })
    })
  }
  key(profile: ProviderProfile): Buffer | undefined {
    if (!profile.keyId) return undefined
    const row = this.db.prepare('SELECT secret FROM credentials WHERE profile_id=? AND scope=? AND id=?').get(profile.id, profile.baseUrl, profile.keyId)
    return row?.secret instanceof Uint8Array ? Buffer.from(row.secret) : undefined
  }

  // ---------------------------------------------------------------- preferences
  pref<T>(key: string): T | undefined {
    const row = this.db.prepare('SELECT data FROM preferences WHERE key=?').get(key)
    return row ? JSON.parse(String(row.data)) as T : undefined
  }
  setPref(key: string, value: unknown): void {
    if (value === undefined || value === null) this.db.prepare('DELETE FROM preferences WHERE key=?').run(key)
    else this.db.prepare('INSERT OR REPLACE INTO preferences VALUES (?,?)').run(key, JSON.stringify(value))
  }
  defaultModel(section: Section): ModelRef | undefined { return this.pref<ModelRef>(`${section}-model`) }
  setDefaultModel(ref: ModelRef | undefined, section: Section): void { this.setPref(`${section}-model`, ref) }

  // ---------------------------------------------------------------- usage (totals stay when a chat is deleted)
  addUsage(profile: { id: string; name: string }, modelId: string, u: VectorUsage, free = false): void {
    const month = new Date().toISOString().slice(0, 7)
    const unpriced = u.cost === undefined && !free ? 1 : 0
    this.db.prepare(`INSERT INTO usage VALUES (?,?,?,?,1,?,?,?,?) ON CONFLICT(month, provider_id, model_id) DO UPDATE SET provider=excluded.provider,
      requests=requests+1, input=input+excluded.input, output=output+excluded.output, cost=cost+excluded.cost, unpriced=unpriced+excluded.unpriced`)
      .run(month, profile.id, profile.name, modelId, Math.round(u.input ?? 0), Math.round(u.output ?? 0), u.cost ?? 0, unpriced)
  }
  usage(month?: string): UsageRow[] {
    return this.db.prepare(`SELECT provider_id AS providerId, MAX(provider) AS provider, model_id AS modelId, SUM(requests) AS requests, SUM(input) AS input, SUM(output) AS output,
      CASE WHEN SUM(unpriced)=SUM(requests) THEN NULL ELSE SUM(cost) END AS cost, SUM(unpriced) AS unpriced
      FROM usage WHERE ? IS NULL OR month=? GROUP BY provider_id, model_id ORDER BY SUM(cost) DESC, SUM(requests) DESC`).all(month ?? null, month ?? null) as unknown as UsageRow[]
  }

  // ---------------------------------------------------------------- chats
  chatList(query = ''): VectorChatSummary[] {
    const q = query.trim().slice(0, 240)
    return this.db.prepare(`SELECT c.id AS id, json_extract(c.data, '$.title') AS title, c.updated AS updated FROM conversations AS c
      WHERE ?1='' OR instr(lower(json_extract(c.data, '$.title')), lower(?1)) > 0
        OR EXISTS (SELECT 1 FROM messages AS m WHERE m.chat_id=c.id AND instr(lower(m.text), lower(?1)) > 0)
      ORDER BY c.updated DESC LIMIT 1000`).all(q) as unknown as VectorChatSummary[]
  }
  chatInfo(id: string): ChatInfo | undefined {
    const row = this.db.prepare('SELECT data FROM conversations WHERE id=?').get(id)
    return row ? JSON.parse(String(row.data)) as ChatInfo : undefined
  }
  messages(id: string): StoredMessage[] {
    return this.db.prepare('SELECT data FROM messages WHERE chat_id=? ORDER BY position').all(id).map((r) => JSON.parse(String(r.data)) as StoredMessage)
  }
  chat(id: string): VectorChat | undefined {
    const info = this.chatInfo(id)
    if (!info) return undefined
    const revisions = this.db.prepare('SELECT saved_at, data FROM revisions WHERE chat_id=? ORDER BY id DESC').all(id).map((r) => ({ savedAt: Number(r.saved_at), messages: JSON.parse(String(r.data)) as VectorMessage[] }))
    return { ...info, messages: this.messages(id).map(shown), revisions }
  }
  saveChat(info: ChatInfo): void {
    this.db.prepare('INSERT INTO conversations VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET updated=excluded.updated, data=excluded.data').run(info.id, info.updated, JSON.stringify(info))
  }
  deleteChat(id: string): void { this.db.prepare('DELETE FROM conversations WHERE id=?').run(id) }
  saveMessage(chatId: string, position: number, m: StoredMessage): void {
    this.db.prepare('INSERT INTO messages VALUES (?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET text=excluded.text, data=excluded.data').run(m.id, chatId, position, m.text, JSON.stringify(m))
  }
  /** Editing or regenerating keeps the old wording under "Earlier versions". */
  branch(chatId: string, position: number, previous: StoredMessage[]): void {
    this.db.prepare('INSERT INTO revisions(chat_id, saved_at, data) VALUES (?,?,?)').run(chatId, Date.now(), JSON.stringify(previous.map(shown)))
    this.db.prepare('DELETE FROM messages WHERE chat_id=? AND position>=?').run(chatId, position)
  }
}
