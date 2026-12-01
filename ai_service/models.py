from datetime import date
from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator


class Document(BaseModel):
    model_config = ConfigDict(extra="forbid")
    filename: str = Field(min_length=1, max_length=200)
    document_type: Literal["claim_form", "receipt", "medical_summary", "other"] = "other"
    patient_name: str | None = Field(default=None, max_length=200)
    participant_id: str | None = Field(default=None, max_length=100)
    invoice_number: str | None = Field(default=None, max_length=100)
    provider: str | None = Field(default=None, max_length=200)
    service_date: date | None = None
    registration_date: date | None = None
    diagnosis: str | None = Field(default=None, max_length=1000)
    procedure: str | None = Field(default=None, max_length=2000)
    total_amount: float | None = Field(default=None, ge=0, le=1e15, allow_inf_nan=False)
    currency: str = Field(default="IDR", pattern=r"^[A-Z]{3}$")
    item_amounts: list[Annotated[float, Field(ge=0, le=1e15, allow_inf_nan=False)]] = Field(
        default_factory=list, max_length=200
    )
    raw_text: str = Field(default="", max_length=60000)

    @field_validator("document_type", mode="before")
    @classmethod
    def accept_legacy_document_types(cls, value):
        # Read records saved by earlier versions without changing source text.
        if not isinstance(value, str):
            return value
        return {
            "formulir": "claim_form",
            "kuitansi": "receipt",
            "resume_medis": "medical_summary",
            "lainnya": "other",
        }.get(value, value)


class ClaimRequest(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    documents: list[Document] = Field(min_length=1, max_length=10)
    use_ai: bool = True


class Evidence(BaseModel):
    source: str
    quote: str


class Finding(BaseModel):
    code: str
    category: str
    severity: Literal["low", "medium", "high"]
    title: str
    explanation: str
    evidence: list[Evidence]
    origin: Literal["rule", "model"] = "rule"
