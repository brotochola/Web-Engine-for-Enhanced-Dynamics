// The sort of a list's first n items in place (E-08), shared by pre-render's visible lights and the shadow pack's stamp
// lights (LW-2: one body for both, each caller with a sorter of its own so each keeps its own scratch).

// PrefixSort.sort: insertion sort up to this many items, merge sort above (E-08).
const SORT_PREFIX_INSERTION_MAX = 64;
const SORT_PREFIX_RUN = 32;

/**
 * Stable bottom-up merge sort of arr[0, n) through tmp (length >= n): runs of
 * SORT_PREFIX_RUN insertion-sorted in place, then merge passes alternating
 * between the two. Stable like the insertion sort it takes over from, so the
 * order is the same, ties included. Slots at n and past it are not touched.
 */
function mergeSortPrefix(arr, tmp, n, compare) {
    for (let lo = 0; lo < n; lo += SORT_PREFIX_RUN) {
        const hi = lo + SORT_PREFIX_RUN < n ? lo + SORT_PREFIX_RUN : n;
        for (let i = lo + 1; i < hi; i++) {
            const item = arr[i];
            let j = i - 1;
            while (j >= lo && compare(arr[j], item) > 0) {
                arr[j + 1] = arr[j];
                j--;
            }
            arr[j + 1] = item;
        }
    }
    // Every run boundary in order: the whole prefix already is (n / RUN compares).
    let ordered = true;
    for (let r = SORT_PREFIX_RUN; r < n; r += SORT_PREFIX_RUN) {
        if (compare(arr[r - 1], arr[r]) > 0) {
            ordered = false;
            break;
        }
    }
    if (ordered) return;
    let src = arr;
    let dst = tmp;
    for (let width = SORT_PREFIX_RUN; width < n; width *= 2) {
        for (let lo = 0; lo < n; lo += 2 * width) {
            const mid = lo + width < n ? lo + width : n;
            const hi = lo + 2 * width < n ? lo + 2 * width : n;
            let i = lo;
            let j = mid;
            let k = lo;
            // Halves already in order (a nearly sorted list): copy, no compares.
            if (j >= hi || compare(src[j - 1], src[j]) <= 0) {
                while (k < hi) dst[k] = src[k++];
                continue;
            }
            while (i < mid && j < hi) dst[k++] = compare(src[i], src[j]) <= 0 ? src[i++] : src[j++];
            while (i < mid) dst[k++] = src[i++];
            while (j < hi) dst[k++] = src[j++];
        }
        const t = src;
        src = dst;
        dst = t;
    }
    if (src !== arr) for (let i = 0; i < n; i++) arr[i] = src[i];
}

/**
 * Sorts arr[0, count) in place by compare, stable, the items at count and past it left where they are; its merge
 * scratch is kept across calls (grown, never reallocated on a steady frame). One per caller.
 */
export class PrefixSort {
    constructor() {
        /** The merge sort's scratch: null until a list first spends the insertion sort's budget. */
        this.tmp = null;
    }

    sort(arr, count, compare) {
        // arr.length is read before the loops on purpose: V8 then checks the array there, not at every item (without it
        // the sorted cases of sortPrefixMicrobench were 5 to 11 % slower).
        const n = Math.min(count | 0, arr.length);
        if (n <= 1) return;
        // Not Array.prototype.sort, even for a list that fills its array (every light visible at the light cap): with
        // a comparator V8 copied the array to sort it, 84 KB/s of garbage in flashlightStressScene at 360 lights, and
        // took 2 to 6 times as long as the path below (sortPrefixMicrobench's full cases).
        // Slots at n and past it are pooled and must stay put. Insertion sort costs ~n on a nearly
        // sorted list (lights spawned in rows: 3.4 µs at 360) and n²/4 moves on
        // one far from sorted (moving lights in entity order: 54 µs at 360).
        // Past SORT_PREFIX_INSERTION_MAX it gets a budget of 16 moves per item;
        // a list that spends it finishes in a merge sort through a scratch kept
        // across frames, grown and never reallocated per frame (E-08).
        const budget = n > SORT_PREFIX_INSERTION_MAX ? n * 16 : Infinity;
        let moves = 0;
        for (let i = 1; i < n; i++) {
            const item = arr[i];
            let j = i - 1;
            while (j >= 0 && compare(arr[j], item) > 0) {
                arr[j + 1] = arr[j];
                j--;
            }
            arr[j + 1] = item;
            moves += i - 1 - j;
            if (moves > budget) {
                let tmp = this.tmp;
                if (!tmp || tmp.length < n) {
                    let cap = tmp ? tmp.length : SORT_PREFIX_INSERTION_MAX * 2;
                    while (cap < n) cap *= 2;
                    tmp = this.tmp = new Array(cap);
                }
                mergeSortPrefix(arr, tmp, n, compare);
                return;
            }
        }
    }
}
