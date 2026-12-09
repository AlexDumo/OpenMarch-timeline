import { QueryClient } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";
import type { DatabaseBeat } from "@/db-functions/beat";
import { beatKeys } from "@/hooks/queries/useBeats";
import { tempoSettingsKey } from "../audioOffset";
import { endTakePreview, previewTake } from "../takePreview";

const beat = (id: number, duration: number) =>
    ({
        id,
        duration,
        position: id,
        include_in_measure: true,
        notes: null,
    }) as DatabaseBeat;
const file = [beat(0, 0), beat(1, 0.5), beat(2, 0.5), beat(3, 0.5)];
const lengths = (client: QueryClient) =>
    client.getQueryData<DatabaseBeat[]>(beatKeys.all())!.map((b) => b.duration);
const offset = (client: QueryClient) =>
    client.getQueryData<{ audio_offset_seconds: number }>(tempoSettingsKey)
        ?.audio_offset_seconds;

describe("the review plays the take", () => {
    const setup = () => {
        const client = new QueryClient();
        client.setQueryData(beatKeys.all(), file);
        client.setQueryData(tempoSettingsKey, {
            id: 0,
            audio_offset_seconds: 0,
        });
        return client;
    };

    it("puts the take's count lengths and music offset on the queries", () => {
        const client = setup();
        const stop = previewTake(client, {
            durations: [0, 2, 0.4, 0.4],
            audioOffset: -3,
        });
        expect(lengths(client)).toEqual([0, 2, 0.4, 0.4]);
        expect(offset(client)).toBe(-3);
        stop();
    });

    it("puts the take back when the file's values reload during the review", () => {
        const client = setup();
        const stop = previewTake(client, {
            durations: [0, 2, 0.4, 0.4],
            audioOffset: -3,
        });
        // a reload landing: the file's values come back
        client.setQueryData(beatKeys.all(), file);
        client.setQueryData(tempoSettingsKey, {
            id: 0,
            audio_offset_seconds: 0,
        });
        expect(lengths(client)).toEqual([0, 2, 0.4, 0.4]);
        expect(offset(client)).toBe(-3);
        stop();
    });

    it("reads the file again when the review ends", () => {
        const client = setup();
        const stop = previewTake(client, {
            durations: [0, 2, 0.4, 0.4],
            audioOffset: -3,
        });
        stop();
        endTakePreview(client);
        expect(client.getQueryState(beatKeys.all())?.isInvalidated).toBe(true);
        expect(client.getQueryState(tempoSettingsKey)?.isInvalidated).toBe(
            true,
        );
    });

    it("lets the file's values back once the review is over", () => {
        const client = setup();
        const stop = previewTake(client, { durations: [0, 2, 0.4, 0.4] });
        stop();
        client.setQueryData(beatKeys.all(), file);
        expect(lengths(client)).toEqual([0, 0.5, 0.5, 0.5]);
        // no offset in the take: the music stays where it was
        expect(offset(client)).toBe(0);
    });
});
