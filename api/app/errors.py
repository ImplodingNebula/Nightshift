"""One error shape for the whole API: {"detail": {"code": ..., "message": ...}}."""
from fastapi import HTTPException


def fail(status: int, code: str, message: str) -> HTTPException:
    return HTTPException(status_code=status, detail={"code": code, "message": message})
