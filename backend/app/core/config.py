from pydantic_settings import BaseSettings


class Settings(BaseSettings):
    DATABASE_URL: str
    SECRET_KEY: str
    ALGORITHM: str = "HS256"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 480
    ADMIN_USERNAME: str = "admin"
    ADMIN_PASSWORD: str = "admin123"
    CORS_ORIGINS: str = "http://localhost:3000"
    PUBLIC_API_URL: str = "http://localhost:8080"
    PUBLIC_APP_URL: str = "http://localhost:3000"
    JIRA_POLL_MINUTES: int = 5
    JIRA_BASE_URL: str = "https://jirarnd.dariarnd.ir"
    UPLOAD_DIR: str = "uploads"
    APP_TIMEZONE: str = "Asia/Tehran"
    # Voice → task draft (docs/voice-to-task-ai.md). "disabled" | "mock" | "http"
    VOICE_AI_PROVIDER: str = "disabled"
    VOICE_AI_URL: str = ""
    VOICE_AI_TOKEN: str = ""
    VOICE_AI_TIMEOUT_SECONDS: float = 210  # total, including one retry
    VOICE_AI_READ_TIMEOUT_SECONDS: float = 45  # idle; TaskMaker pings every 15 s
    VOICE_AI_MAX_AUDIO_MB: int = 10
    VOICE_AI_MOCK_DELAY_SECONDS: float = 1.5

    model_config = {"env_file": ".env"}


settings = Settings()
