from app.services.dataset_preparation.retail_profiling import profile_retail_sales
from app.services.dataset_preparation import prepare_demand_dataset
from app.services.sales_processing import process_sales_records


def _sale(item_id, transaction_id, quantity=2):
    return {
        "id": item_id,
        "transactionId": transaction_id,
        "productId": "product-private-id",
        "quantity": quantity,
        "soldAt": "2026-01-02T10:00:00Z",
        "unitPriceInCents": 500,
        "totalPriceInCents": quantity * 500,
    }


def test_distinct_sale_item_ids_survive_identical_business_values():
    profile = profile_retail_sales([
        _sale("item-a", "transaction-a"),
        _sale("item-b", "transaction-a"),
    ])

    assert profile.report.structurally_valid_sales_rows == 2
    assert profile.report.identical_business_value_groups_with_distinct_ids == 1
    assert profile.report.rows_submitted_to_preparation == 2
    assert [row["id"] for row in profile.sales_for_preparation] == ["item-a", "item-b"]

    prepared = prepare_demand_dataset(profile.sales_for_preparation)
    assert prepared.products[0].observations[0].observedQuantity == 4
    assert prepared.products[0].observations[0].saleCount == 2


def test_identical_values_without_source_ids_are_reported_separately():
    first = _sale(None, "transaction-a")
    second = _sale(None, "transaction-b")
    profile = profile_retail_sales([first, second])

    assert profile.report.rows_missing_sale_item_id == 2
    assert profile.report.identical_business_value_groups_with_distinct_ids == 0
    assert profile.report.ambiguous_identical_business_value_groups == 1
    assert profile.report.ambiguous_identical_business_value_rows == 2
    assert profile.report.rows_submitted_to_preparation == 2
    assert profile.report.rows_retained_after_processor_deduplication is None
    processor_result = process_sales_records(profile.sales_for_preparation)
    assert processor_result.valid_count == 1
    assert processor_result.duplicate_count == 1


def test_repeated_sale_item_identity_excludes_entire_group_before_preparation():
    profile = profile_retail_sales([
        _sale("reused-item-id", "transaction-a"),
        _sale("reused-item-id", "transaction-b", quantity=9),
        _sale("unique-item-id", "transaction-c"),
    ])

    assert profile.report.structurally_valid_sales_rows == 3
    assert profile.report.repeated_sale_item_id_groups == 1
    assert profile.report.valid_rows_excluded_for_repeated_sale_item_id == 2
    assert profile.report.rows_submitted_to_preparation == 1
    assert [row["id"] for row in profile.sales_for_preparation] == ["unique-item-id"]
    report_json = profile.report.model_dump_json()
    for source_id in ("product-private-id", "reused-item-id", "unique-item-id", "transaction-a"):
        assert source_id not in report_json


def test_unknown_observation_evidence_does_not_qualify_or_impute_a_zero():
    profile = profile_retail_sales([_sale("item-a", "transaction-a")])

    assert profile.report.structurally_valid_sales_rows == 1
    assert profile.report.demand_eligible_product_days == 0
    assert profile.report.completeness_unknown_product_days == 1
    assert profile.report.availability_unknown_product_days == 1
    assert profile.report.censoring_unknown_product_days == 1
    assert profile.report.demand_ineligibility_reasons == {"observation_evidence_missing": 1}
    assert profile.sales_for_preparation[0]["quantity"] == 2
    assert profile.report.stock_events_prove_historical_availability is False


def test_stock_movements_are_reported_as_partial_signals_only():
    profile = profile_retail_sales(
        [],
        [{
            "id": "event-private-id",
            "productId": "product-private-id",
            "eventType": "STOCK_IN",
            "quantity": 10,
            "createdAt": "2026-01-02T10:00:00Z",
        }],
    )

    assert profile.report.stock_event_rows_received == 1
    assert profile.report.stock_event_counts_by_type == {"STOCK_IN": 1}
    assert profile.report.stock_events_prove_historical_availability is False
    assert "event-private-id" not in profile.report.model_dump_json()


def test_malformed_stock_event_type_is_counted_without_crashing():
    profile = profile_retail_sales([], [{
        "productId": "product-private-id",
        "eventType": ["STOCK_IN"],
        "quantity": 1,
        "createdAt": "2026-01-02T10:00:00Z",
    }])

    assert profile.report.invalid_stock_event_rows_count == 1
