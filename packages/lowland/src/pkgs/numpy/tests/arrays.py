# SPDX-License-Identifier: MIT
# Each part of NumPy that is compiled code, checked against known answers.
import copy
import importlib.metadata
import sys
import warnings
from concurrent.futures import ThreadPoolExecutor

import numpy as np

warnings.simplefilter("error")


def raises(error, call):
    try:
        call()
    except error:
        return True
    return False


# Loops over every kind of element, sorting and text.
a = np.arange(24.0).reshape(2, 3, 4)
assert (a.sum(axis=(0, 2)) == [60, 92, 124]).all()
assert np.einsum("ijk,ijk->", a, a) == (np.arange(24) ** 2).sum() == 4324
for kind in "bhilqBHILQefdgFDG":
    x = np.arange(100, dtype=kind)
    assert (x + x).sum() == 9900 or kind in "bB", kind
    assert (np.sort(x[::-1]) == x).all(), kind
assert np.char.upper(np.array(["low", "land"])).tolist() == ["LOW", "LAND"]
assert np.array(["low", "land"], dtype=np.dtypes.StringDType()).tolist() == ["low", "land"]

# Linear algebra. A failure inside LAPACK is an exception, not NaN.
h = 1 / (np.arange(6)[:, None] + np.arange(6) + 1)
np.testing.assert_allclose(np.linalg.solve(h, h.sum(axis=1)), np.ones(6), rtol=1e-8)
u, s, vt = np.linalg.svd(h)
np.testing.assert_allclose((u * s) @ vt, h, atol=1e-14)
np.testing.assert_allclose(np.linalg.eigvals([[0, 1], [-1, 0]]), [1j, -1j], atol=1e-15)
assert raises(np.linalg.LinAlgError, lambda: np.linalg.inv(np.ones((2, 2))))
assert raises(np.linalg.LinAlgError, lambda: np.linalg.cholesky(-np.eye(2)))
assert raises(RuntimeWarning, lambda: np.arange(3) // 0)

x = np.sin(np.arange(4096) * 2 * np.pi * 7 / 4096)
assert np.abs(np.fft.rfft(x)).argmax() == 7
np.testing.assert_allclose(np.fft.irfft(np.fft.rfft(x)), x, atol=1e-14)

# Both generators give the numbers they do elsewhere. They count with integers
# of different sizes, in functions of the same name.
rng = np.random.default_rng(1)
np.testing.assert_allclose(rng.random(2), [0.5118216247148916, 0.9504636963259353])
assert np.random.default_rng(1).multinomial(20, [0.2, 0.3, 0.5]).sum() == 20
assert np.random.default_rng(1).binomial(2**40, 0.5) > 2**32
assert np.random.RandomState(1).multinomial(20, [0.2, 0.3, 0.5]).tolist() == [4, 7, 9]

# Methods Python calls with a parameter that NumPy ignores.
assert copy.copy(np.float64(2)) == 2
b = np.zeros(2, dtype="i4")
with warnings.catch_warnings():
    warnings.simplefilter("ignore")
    b.dtype = "u4"
assert b.dtype == np.uint32

# Threads run NumPy's loops side by side.
data = rng.random(200_000)
with ThreadPoolExecutor(4) as pool:
    results = list(pool.map(lambda _: np.sort(data).sum(), range(8)))
np.testing.assert_allclose(results, data.sum())

assert "numpy.linalg._umath_linalg" in sys.builtin_module_names
# pip finds it, and what asks for the standard array interface.
assert importlib.metadata.version("numpy") == np.__version__
assert importlib.metadata.entry_points(group="array_api")["numpy"].load() is np
print("numpy", np.__version__)
