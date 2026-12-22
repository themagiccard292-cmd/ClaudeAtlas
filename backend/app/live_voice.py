"""“Work while I speak”: a task starts while the user is still talking.

The UI sends the sentence so far again and again (`voice.partial`). Words that two transcriptions in a row agree on are certain
enough to act on: the first few start the run, later ones reach the AI together with the result of its next action
(see AgentRunner.add_words), so nothing has to be restarted. The complete sentence is transcribed once more at the end; if
it differs from what was acted on, the AI is told what was really said. Actions that need the user's OK wait for that moment.
"""
from __future__ import annotations

import asyncio
import re
from dataclasses import dataclass, field

START_WORDS = 4  # certain words needed to start a task in the middle of a sentence
START_WORDS_PAUSE = 2  # ... or when the speaker takes a breath

_FIX = re.compile(
    r"^(no|nope|stop|cancel|actually|hold on|hang on|never ?mind|not that|undo|scratch that|forget (it|that)|wait(?! (for|until|till|a (few|couple))\b))\b"
    r"|\b(no wait|scratch that|never ?mind|i mean|i meant|hold on|stop (it|that|now)|wait no|not that one)\b", re.I)
_STOP = re.compile(r"^(please |ok |okay |no |hey )*(stop|cancel|abort|never ?mind|forget it)( (it|that|now|please|everything|working))*$", re.I)


def plain(word: str) -> str:
    return re.sub(r"[^\w]", "", word.lower())


def words(text: str) -> list[str]:
    return [w for w in text.split() if plain(w)]


def common(a: list[str], b: list[str]) -> int:
    n = 0
    while n < min(len(a), len(b)) and plain(a[n]) == plain(b[n]):
        n += 1
    return n


def is_correction(text: str) -> bool:
    return bool(_FIX.search(" ".join(plain(w) for w in words(text))))


def is_stop(text: str) -> bool:
    """The whole sentence, or its last part after a comma or full stop, says stop. ("... and click cancel" does not.)"""
    parts = [p for p in re.split(r"[.,!?;:]+\s*", text) if words(p)]
    return any(_STOP.match(" ".join(plain(w) for w in words(p))) for p in (text, *parts[-1:]))


@dataclass
class Utterance:
    """One sentence as it grows."""
    id: str
    said: list[str] = field(default_factory=list)  # words the AI already has
    last: list[str] = field(default_factory=list)  # the previous transcription
    joined: bool = False  # a run was in progress during this sentence; if it ends (Stop, an error), the sentence must not start another
    holding: bool = False  # a correction was heard: the rest waits for the end of the sentence

    def hear(self, text: str, pause: bool, running: bool) -> str:
        """A new transcription of the sentence so far. Returns the words that are now certain and new."""
        now = words(text)
        sure = len(now) if pause else min(common(now, self.last), max(0, len(now) - 1))  # the last word may be cut off
        self.last = now
        if self.holding or common(now, self.said) < len(self.said):  # it changed its mind about earlier words: wait for the end
            return ""
        if sure <= len(self.said):
            return ""
        if not running and not self.said and sure < (START_WORDS_PAUSE if pause else START_WORDS):
            return ""
        return " ".join(now[len(self.said):sure])

    def rest(self, text: str) -> tuple[str, bool]:
        """The complete sentence is known. Returns (what the AI does not have yet, whether earlier words were wrong)."""
        now = words(text)
        if common(now, self.said) < len(self.said):
            return " ".join(now), True
        return " ".join(now[len(self.said):]), False


class LiveVoice:
    def __init__(self) -> None:
        self.current: Utterance | None = None
        self.lock = asyncio.Lock()  # one transcription at a time
        self.done: set[str] = set()  # finished sentences: a late partial must not restart them

    def get(self, uid: str) -> Utterance | None:
        if uid in self.done:
            return None
        if self.current is None or self.current.id != uid:
            self.current = Utterance(uid)
        return self.current

    def close(self, uid: str) -> Utterance:
        u = self.current if self.current and self.current.id == uid else Utterance(uid)
        self.current = None
        if len(self.done) > 50:
            self.done.clear()
        self.done.add(uid)
        return u
