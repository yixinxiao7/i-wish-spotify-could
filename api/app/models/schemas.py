from pydantic import BaseModel, Field


class Code(BaseModel):
    code: str
    redirect_uri: str = Field(min_length=1)

class Pagination(BaseModel):
    offset: int
    limit: int

class SongPostData(BaseModel):
    songId: str
    playlistIds: list[str]

class PlaybackModel(BaseModel):
    songId: str

class StartPlaybackData(PlaybackModel):
    positionMs: int = Field(default=0, ge=0)

class SeekPlaybackData(BaseModel):
    trackId: str = Field(min_length=1)
    positionMs: int = Field(ge=0)

class PinPostData(BaseModel):
    playlistId: str = Field(min_length=1)
    pinned: bool

class RemoveSongData(BaseModel):
    songId: str = Field(min_length=1)
