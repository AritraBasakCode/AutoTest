import os

import uvicorn
from backend.app.main import app


if __name__ == "__main__":
    uvicorn.run(
        app,
        host=os.environ.get("AUTOTEST_HOST", "127.0.0.1"),
        port=int(os.environ.get("AUTOTEST_PORT", "8765")),
        log_level="warning",
    )
