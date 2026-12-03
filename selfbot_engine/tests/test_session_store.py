import pytest

from selfbot_engine.session_store import SessionError, SessionStore

SESSION = "1BVtsOKLMBu7x-session-string-value"


def test_roundtrip_encrypts_the_session(tmp_path):
    store = SessionStore(tmp_path / "telegram.session", "k" * 20)
    assert store.load() is None
    store.save(SESSION)
    assert store.load() == SESSION
    raw = (tmp_path / "telegram.session").read_bytes().decode("latin-1")
    assert SESSION not in raw


def test_wrong_key_cannot_read_the_session(tmp_path):
    path = tmp_path / "telegram.session"
    SessionStore(path, "a" * 20).save(SESSION)
    with pytest.raises(SessionError):
        SessionStore(path, "b" * 20).load()


def test_tampered_file_is_rejected(tmp_path):
    path = tmp_path / "telegram.session"
    store = SessionStore(path, "c" * 20)
    store.save(SESSION)
    data = bytearray(path.read_bytes())
    data[-1] ^= 0xFF
    path.write_bytes(bytes(data))
    with pytest.raises(SessionError):
        store.load()


def test_short_key_is_rejected(tmp_path):
    with pytest.raises(SessionError):
        SessionStore(tmp_path / "telegram.session", "short")


def test_clear_removes_the_file(tmp_path):
    path = tmp_path / "telegram.session"
    store = SessionStore(path, "d" * 20)
    store.save(SESSION)
    store.clear()
    assert not path.exists()
    assert store.load() is None
