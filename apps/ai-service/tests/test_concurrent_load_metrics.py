from benchmarks.concurrent_load import _percentile


def test_tail_percentiles_require_their_documented_sample_sizes():
    twenty = list(range(1, 21))
    ninety_nine = list(range(1, 100))
    one_hundred = list(range(1, 101))

    assert _percentile(twenty, 0.95, 20) == 19
    assert _percentile(twenty, 0.99, 100) is None
    assert _percentile(ninety_nine, 0.99, 100) is None
    assert _percentile(one_hundred, 0.95, 20) == 95
    assert _percentile(one_hundred, 0.99, 100) == 99
