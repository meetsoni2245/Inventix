"""Sales data processing routes."""

from fastapi import APIRouter, HTTPException

from app.schemas.sales import ProcessSalesRequest, ProcessSalesResponse
from app.services.sales_processing import dataframe_to_records, process_sales_records

router = APIRouter(prefix="/sales", tags=["sales-processing"])
MAX_SALES_RECORDS = 100_000


@router.post("/process", response_model=ProcessSalesResponse)
def process_sales(payload: ProcessSalesRequest) -> ProcessSalesResponse:
    """Accept backend-shaped sales records and return a cleaned dataset."""
    if len(payload.sales) > MAX_SALES_RECORDS:
        raise HTTPException(status_code=413, detail="Sales processing request exceeds the record limit.")
    result = process_sales_records([record.model_dump() for record in payload.sales])
    return ProcessSalesResponse(
        receivedCount=result.received_count,
        validCount=result.valid_count,
        droppedInvalidCount=result.dropped_invalid_count,
        duplicateCount=result.duplicate_count,
        records=dataframe_to_records(result.dataframe),
    )
