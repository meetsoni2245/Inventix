"""Safety checks for request-local fold training data reuse."""

from concurrent.futures import ThreadPoolExecutor
import threading

from app.services.forecasting.evaluation import evaluate_models_walk_forward
from benchmarks.retail_data import make_series


def test_candidate_dispatch_does_not_mutate_cached_fold_inputs(monkeypatch):
    import app.services.forecasting.evaluation as evaluation

    series = make_series(0, 90, pattern="weekly_seasonal")
    original_dispatch = evaluation._dispatch_model_prediction
    expected_inputs = {}
    context_ids = {}

    def guarded_dispatch(*, model_name, train_series, **kwargs):
        fold_key = (
            train_series.firstObservedDate,
            train_series.lastObservedDate,
            train_series.historySpanDays,
        )
        before = train_series.model_dump(mode="python")
        if fold_key in expected_inputs:
            assert before == expected_inputs[fold_key]
            assert id(train_series) == context_ids[fold_key]
        else:
            expected_inputs[fold_key] = before
            context_ids[fold_key] = id(train_series)

        predictions = original_dispatch(
            model_name=model_name,
            train_series=train_series,
            **kwargs,
        )
        assert train_series.model_dump(mode="python") == before
        return predictions

    monkeypatch.setattr(evaluation, "_dispatch_model_prediction", guarded_dispatch)
    result = evaluate_models_walk_forward(
        series,
        eval_horizon_days=7,
        num_folds=3,
        window_days=7,
    )

    assert result.completedFolds == 3
    assert len(expected_inputs) == result.completedFolds
    assert all(model.status == "evaluated" for model in result.models.values())


def test_concurrent_evaluations_keep_fold_caches_isolated_and_deterministic(monkeypatch):
    import app.services.forecasting.evaluation as evaluation

    first = make_series(0, 90, pattern="weekly_seasonal").model_copy(
        update={"productId": "tenant-a-product"}
    )
    second = first.model_copy(update={"productId": "tenant-b-product"}, deep=True)
    original_dispatch = evaluation._dispatch_model_prediction
    first_call_barrier = threading.Barrier(2)
    final_call_barrier = threading.Barrier(2)
    lock = threading.Lock()
    call_counts = {}
    context_ids: dict[int, dict[tuple[str | None, str | None, int], set[int]]] = {}

    def synchronized_dispatch(*, model_name, train_series, **kwargs):
        thread_id = threading.get_ident()
        fold_key = (
            train_series.firstObservedDate,
            train_series.lastObservedDate,
            train_series.historySpanDays,
        )
        with lock:
            call_counts[thread_id] = call_counts.get(thread_id, 0) + 1
            call_number = call_counts[thread_id]
            context_ids.setdefault(thread_id, {}).setdefault(fold_key, set()).add(id(train_series))

        if call_number == 1:
            first_call_barrier.wait(timeout=30)

        result = original_dispatch(
            model_name=model_name,
            train_series=train_series,
            **kwargs,
        )
        if call_number == 15:
            final_call_barrier.wait(timeout=30)
        return result

    monkeypatch.setattr(evaluation, "_dispatch_model_prediction", synchronized_dispatch)
    with ThreadPoolExecutor(max_workers=2) as pool:
        first_future = pool.submit(
            evaluate_models_walk_forward,
            first,
            eval_horizon_days=7,
            num_folds=3,
            window_days=7,
        )
        second_future = pool.submit(
            evaluate_models_walk_forward,
            second,
            eval_horizon_days=7,
            num_folds=3,
            window_days=7,
        )
        first_result = first_future.result(timeout=60)
        second_result = second_future.result(timeout=60)

    assert len(call_counts) == 2
    assert set(call_counts.values()) == {15}
    assert first_result.productId == "tenant-a-product"
    assert second_result.productId == "tenant-b-product"
    assert first_result.models == second_result.models
    assert first_result.evaluationWindows == second_result.evaluationWindows

    cache_ids_by_request = []
    for per_fold_ids in context_ids.values():
        assert len(per_fold_ids) == 3
        assert all(len(ids) == 1 for ids in per_fold_ids.values())
        cache_ids_by_request.append({next(iter(ids)) for ids in per_fold_ids.values()})
    assert cache_ids_by_request[0].isdisjoint(cache_ids_by_request[1])
