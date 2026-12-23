"""Which spoken words are acted on before the sentence is finished."""
import pytest

from app.live_voice import LiveVoice, Utterance, is_correction, is_stop


def test_a_task_starts_mid_sentence_only_with_words_two_transcriptions_agree_on():
    u = Utterance("a")
    assert u.hear("Open Chrome and go", False, False) == ""  # heard once: not certain
    assert u.hear("Open Chrome and go to you", False, False) == "Open Chrome and go"  # agreed; "you" may be cut off
    u.said = "Open Chrome and go".split()
    assert u.hear("Open Chrome and go to YouTube", False, True) == "to"
    u.said.append("to")
    assert u.rest("Open Chrome and go to YouTube.") == ("YouTube.", False)


def test_a_breath_makes_the_words_so_far_certain():
    assert Utterance("a").hear("Open Notepad", True, False) == "Open Notepad"
    assert Utterance("a").hear("Um", True, False) == ""


def test_misheard_words_are_corrected_with_the_whole_sentence():
    u = Utterance("a", said="open the calendar".split())
    assert u.hear("Open the calculator and", False, True) == ""
    assert u.rest("Open the calculator and add two numbers") == ("Open the calculator and add two numbers", True)


@pytest.mark.parametrize("text,fix", [("no open Firefox", True), ("wait, not that", True), ("Stop!", True), ("actually make it blue", True), ("to Bob, I mean to Bill", True),
                                      ("wait for it to load", False), ("and then save it", False), ("nothing else", False), ("add a note", False)])
def test_corrections(text, fix):
    assert is_correction(text) is fix


@pytest.mark.parametrize("text,stop", [("Stop.", True), ("stop it", True), ("no, stop", True), ("Never mind", True), ("cancel that please", True), ("stop the music", False), ("stop and open Paint", False), ("no", False), ("Open the dialog and click cancel.", False), ("Open Chrome. Stop.", True), ("press start, then stop", False), ("Open Chrome, no, stop it!", True)])
def test_stop(text, stop):
    assert is_stop(text) is stop


async def test_a_late_partial_cannot_reopen_a_finished_sentence():
    v = LiveVoice()
    assert v.get("a").id == "a"
    v.close("a")
    assert v.get("a") is None and v.get("b").id == "b"
