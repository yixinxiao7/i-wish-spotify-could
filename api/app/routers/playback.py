import logging
from collections.abc import Callable
from fastapi import APIRouter, HTTPException
from app.services.playback_services import toggle_playback, seek_playback, PlaybackError
from app.services.token_service import get_valid_token
from app.services.http_client import SpotifyRateLimitedError
from app.routers.playlists import RATE_LIMIT_DETAIL
from app.models.schemas import PlaybackModel, SeekPlaybackData, StartPlaybackData

logger = logging.getLogger(__name__)
router = APIRouter()

SESSION_EXPIRED_DETAIL = "Your Spotify session expired. Log in again."
NO_DEVICE_DETAIL = "Open Spotify on a device, then try again."
PREMIUM_DETAIL = "Playback control requires Spotify Premium."
REFUSED_DETAIL = "Spotify refused to play this song on your device."
SEEK_REFUSED_DETAIL = "Spotify refused to skip to that point."
TRACK_CHANGED_DETAIL = "Spotify isn't playing this song anymore. Press play to start it again."
UPSTREAM_DETAIL = "Couldn't reach Spotify playback. Try again."


def _run(action: str, command: Callable[[str], dict | None]) -> dict | None:
    '''
    Run `command` with a valid token and return its result, mapping every
    failure to a real HTTP status.
    Returning a (body, status) tuple would be serialized as HTTP 200, and a
    bare 500 would reach the browser as a misleading CORS error.
    '''
    try:
        token = get_valid_token()
    except Exception as e:
        logger.warning("Could not get a valid token for playback: %s", str(e))
        raise HTTPException(status_code=401, detail=SESSION_EXPIRED_DETAIL)
    try:
        return command(token)
    except SpotifyRateLimitedError as e:
        logger.warning("Rate limited during playback %s: %s", action, str(e))
        raise HTTPException(status_code=429, detail=RATE_LIMIT_DETAIL)
    except PlaybackError as e:
        logger.warning("Playback %s failed: %s", action, str(e))
        if e.reason in ("NO_DEVICE", "NO_ACTIVE_DEVICE"):
            raise HTTPException(status_code=409, detail=NO_DEVICE_DETAIL)
        if e.reason == "TRACK_CHANGED":
            raise HTTPException(status_code=409, detail=TRACK_CHANGED_DETAIL)
        if e.status == 403 and e.reason == "PREMIUM_REQUIRED":
            raise HTTPException(status_code=403, detail=PREMIUM_DETAIL)
        if e.status == 403 and action == "pause":
            return None  # restriction on pause means already paused: end state holds
        if e.status == 403:
            detail = SEEK_REFUSED_DETAIL if action == "seek" else REFUSED_DETAIL
            raise HTTPException(status_code=403, detail=detail)
        raise HTTPException(status_code=502, detail=UPSTREAM_DETAIL)
    except Exception as e:
        logger.error("Unexpected playback %s failure: %s", action, str(e))
        raise HTTPException(status_code=502, detail=UPSTREAM_DETAIL)


@router.put("/start")
def start_playback(playback_data: StartPlaybackData):
    playing = _run("play", lambda token: toggle_playback(
        token, action="play", song_id=playback_data.songId, position_ms=playback_data.positionMs
    ))
    return {"message": "Playback started successfully", **playing}


@router.put("/stop")
def stop_playback(playback_data: PlaybackModel):
    _run("pause", lambda token: toggle_playback(token, action="pause", song_id=playback_data.songId))
    return {"message": "Playback stopped successfully"}


@router.put("/seek")
def seek(seek_data: SeekPlaybackData):
    _run("seek", lambda token: seek_playback(token, seek_data.trackId, seek_data.positionMs))
    return {"message": "Playback position changed successfully"}
