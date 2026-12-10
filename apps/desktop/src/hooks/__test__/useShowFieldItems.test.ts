import { describe, expect, it } from "vitest";
import type { UseQueryResult } from "@tanstack/react-query";
import { _combineShowFieldItemsQueries } from "../useShowFieldItems";

type Results = Parameters<typeof _combineShowFieldItemsQueries>[0];

const ok = <T>(data: T) =>
    ({ data, isLoading: false, isError: false }) as UseQueryResult<T>;
const waiting = () =>
    ({
        data: undefined,
        isLoading: true,
        isError: false,
    }) as UseQueryResult<never>;
/** A read that failed: with nothing read before, or keeping what an earlier read got. */
const failed = <T>(data?: T) =>
    ({ data, isLoading: false, isError: true }) as UseQueryResult<T>;

const ITEMS = [{ id: 1, marcher_id: 10 }] as Results[0]["data"];
const GEOMETRY = [{ item_id: 1, beat_id: 0 }] as Results[1]["data"];

const reads = (overrides: Partial<Record<0 | 1 | 2 | 3, unknown>> = {}) =>
    [
        overrides[0] ?? ok(ITEMS),
        overrides[1] ?? ok(GEOMETRY),
        overrides[2] ?? ok([]),
        overrides[3] ?? ok([]),
    ] as Results;

describe("_combineShowFieldItemsQueries", () => {
    it("is ready with every read answered", () => {
        const combined = _combineShowFieldItemsQueries(reads());
        expect(combined).toMatchObject({ isLoading: false, hasError: false });
        expect(combined.itemRows).toBe(ITEMS);
        expect(combined.geometry).toBe(GEOMETRY);
    });

    it.each([0, 1, 2, 3] as const)(
        "waits while read %i hasn't answered",
        (index) => {
            expect(
                _combineShowFieldItemsQueries(reads({ [index]: waiting() })),
            ).toMatchObject({ isLoading: true, hasError: false });
        },
    );

    it.each([0, 1] as const)(
        "fails when read %i (the items or their Outlines) fails with nothing read before",
        (index) => {
            expect(
                _combineShowFieldItemsQueries(reads({ [index]: failed() })),
            ).toMatchObject({ isLoading: false, hasError: true });
        },
    );

    it("keeps drawing the props when a refetch fails after a good read", () => {
        const combined = _combineShowFieldItemsQueries(
            reads({ 0: failed(ITEMS), 1: failed(GEOMETRY) }),
        );
        expect(combined).toMatchObject({ isLoading: false, hasError: false });
        expect(combined.itemRows).toBe(ITEMS);
    });

    it("treats a failed cues or assets read as none, as the rest of the app does", () => {
        const combined = _combineShowFieldItemsQueries(
            reads({ 2: failed(), 3: failed() }),
        );
        expect(combined).toMatchObject({ isLoading: false, hasError: false });
        expect(combined.assets).toBeUndefined();
    });
});
