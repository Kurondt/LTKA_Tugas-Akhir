from pathlib import Path

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

ROOT = Path(__file__).resolve().parents[1]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=ROOT / ".env", extra="ignore")
    llm_api_key: str = ""
    llm_base_url: str = "https://api.openai.com/v1"
    llm_model: str = ""
    vision_enabled: bool = False
    llm_json_mode: bool = True
    llm_timeout: float = 90
    processing_concurrency: int = Field(default=3, ge=1, le=10)
    demo_mode: bool = False
    internal_api_token: str = ""

    @property
    def ai_ready(self) -> bool:
        return bool(self.llm_api_key.strip() and self.llm_model.strip())
