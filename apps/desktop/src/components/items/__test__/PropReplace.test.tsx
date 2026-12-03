import {
    act,
    cleanup,
    fireEvent,
    screen,
    waitFor,
    within,
} from "@testing-library/react";
import {
    afterEach,
    beforeAll,
    describe,
    expect,
    it as plainIt,
    vi,
} from "vitest";
import { describeDbTests, schema, type DbConnection } from "@/test/base";
import {
    harnessQueryClient,
    probed,
    setUpFeature,
} from "@/test/featureHarness";
import tolgee from "@/global/singletons/Tolgee";
import { stopTimelineResolver } from "@/timeline/timelineStore";
import { createItems, getItems, type NewItemArgs } from "@/db-functions/items";
import { addShowAssetInTransaction } from "@/db-functions/showAssets";
import { performUndo } from "@/db-functions/history";
import { showAssetRefValue } from "@/showAssets/ref";
import { tableNamesToQueryKeys } from "@/hooks/queries/utils";
import SidebarModal from "@/components/sidebar/SidebarModal";
import { useSidebarModalStore } from "@/stores/SidebarModalStore";
import { openItemEditor } from "@/components/items/openItemEditor";
import { PropListContents } from "@/components/items/PropsModal";
import { useUiSettingsStore } from "@/stores/UiSettingsStore";
import { carryPropDisplaySettings } from "@/items/propDisplaySettings";

/**
 * Replace with a 3D prop, from a prop's Edit panel: the Model row, the picker with the show's
 * imported models, and the new prop that takes the old one's place in one undo step.
 */

const app = vi.hoisted(() => ({ client: (): unknown => null }));
vi.mock("@/App", () => ({
    get queryClient() {
        return app.client();
    },
}));
app.client = harnessQueryClient;

beforeAll(async () => {
    await tolgee.run();
    // jsdom has no object URLs
    URL.createObjectURL ??= () => "blob:test";
    URL.revokeObjectURL ??= () => {};
});

afterEach(() => {
    cleanup();
    stopTimelineResolver();
    const { uiSettings, setUiSettings } = useUiSettingsStore.getState();
    setUiSettings({ ...uiSettings, hiddenPropIds: {}, propNameOverrides: {} });
});

const PAGE = 1;

/** Stores a model asset as an import would, without running the import */
async function storeModel(
    db: DbConnection,
    name: string,
    sizeM: { width: number; depth: number; height: number },
    tag: number,
) {
    const { ref } = await db.transaction((tx) =>
        addShowAssetInTransaction({
            tx,
            asset: {
                kind: "model",
                name,
                parts: {
                    model: new Uint8Array([tag, 1]),
                    distant: new Uint8Array([tag, 2]),
                },
                sidecar: {
                    format: "openmarch-model/1",
                    sizeM,
                    plan: {},
                    facing: { front: "+z", turnDeg: 0 },
                },
            },
        }),
    );
    return showAssetRefValue(ref);
}

const box = (
    beatId: number,
    extra: Partial<NewItemArgs> = {},
): NewItemArgs => ({
    kind: "prop",
    name: "Box",
    surfaceType: "obstacle",
    home: [100, 100],
    beatId,
    geometry: {
        outlineType: "rectangle",
        width: 3,
        depth: 0.3,
        height: 2,
        rotation: 30,
    },
    ...extra,
});

const firstBeat = async (db: DbConnection) =>
    (await db
        .select({ id: schema.beats.id })
        .from(schema.beats)
        .orderBy(schema.beats.position)
        .get())!.id;

/** Hides the prop and shows its name, as its eye and the Show names switch do */
const hideAndName = (itemId: number) => {
    const { uiSettings, setUiSettings } = useUiSettingsStore.getState();
    setUiSettings({
        ...uiSettings,
        hiddenPropIds: { [itemId]: true },
        propNameOverrides: { [itemId]: true },
    });
};
const displaySettings = () => {
    const { hiddenPropIds, propNameOverrides } =
        useUiSettingsStore.getState().uiSettings;
    return { hiddenPropIds, propNameOverrides };
};

/** Opens the prop's Edit panel, picks the model and presses Replace */
async function replaceFromEditPanel(db: DbConnection, modelName: string) {
    await act(async () => openItemEditor((await getItems({ db }))[0]!));
    const row = await screen.findByTestId("prop-model-row");
    fireEvent.click(
        within(row).getByRole("button", { name: "Replace with a 3D prop…" }),
    );
    const picker = await screen.findByTestId("prop-replace");
    fireEvent.click(
        within(picker).getByRole("button", { name: new RegExp(modelName) }),
    );
    fireEvent.click(within(picker).getByRole("button", { name: "Replace" }));
}

const refreshAfterUndo = () =>
    act(async () => {
        for (const queryKey of tableNamesToQueryKeys(
            new Set(["items", "item_geometry", "marchers"]),
        ))
            await harnessQueryClient()!.invalidateQueries({ queryKey });
    });

describe("carryPropDisplaySettings", () => {
    plainIt(
        "gives each new prop the old one's hidden and name settings",
        () => {
            expect(
                carryPropDisplaySettings(
                    {
                        hiddenPropIds: { 3: true, 9: false },
                        propNameOverrides: { 3: false },
                    },
                    [
                        { from: 3, to: 7 },
                        { from: 4, to: 8 },
                    ],
                ),
            ).toEqual({
                hiddenPropIds: { 3: true, 9: false, 7: true },
                propNameOverrides: { 3: false, 7: false },
            });
        },
    );
});

describeDbTests("Replace with a 3D prop", (it) => {
    it("replaces a prop from its Edit panel with an imported model, and one undo brings it back", async ({
        db,
        marchersAndPages,
    }) => {
        expect(marchersAndPages).toBeDefined();
        const crate = await storeModel(
            db,
            "Crate",
            { width: 0.5, depth: 0.4, height: 1 },
            1,
        );
        const [old] = await createItems({
            db,
            newItems: [box(await firstBeat(db))],
        });
        await setUpFeature(<SidebarModal />, PAGE, []);
        await act(async () => openItemEditor((await getItems({ db }))[0]!));

        // The Model row: a block until it has a model
        const row = await screen.findByTestId("prop-model-row");
        expect(row).toHaveTextContent("Plain block");
        fireEvent.click(
            within(row).getByRole("button", {
                name: "Replace with a 3D prop…",
            }),
        );

        // The picker: Import… and the show's models; Replace waits for a pick
        const picker = await screen.findByTestId("prop-replace");
        expect(picker).toHaveTextContent("Box");
        const replace = within(picker).getByRole("button", { name: "Replace" });
        expect(replace).toBeDisabled();
        expect(
            within(picker).getByRole("button", { name: "Import…" }),
        ).toBeTruthy();
        const tile = within(picker).getByRole("button", { name: /Crate/ });
        fireEvent.click(tile);
        expect(tile).toHaveAttribute("aria-pressed", "true");
        fireEvent.click(replace);

        // A new prop on the old one's drill, as tall as it, selected, in its Edit panel
        await waitFor(async () =>
            expect((await getItems({ db }))[0]!.model).toBe(crate),
        );
        const [replaced] = await getItems({ db });
        expect(replaced!.id).not.toBe(old!.id);
        expect(replaced!.marcher_id).toBe(old!.marcher_id);
        const rows = await db.select().from(schema.item_geometry).all();
        expect(
            rows.map((r) => [r.width, r.depth, r.height, r.rotation]),
        ).toEqual([[1, 0.8, 2, 30]]);
        await waitFor(() =>
            expect(probed().selectedMarchers.map((m) => m.id)).toEqual([
                old!.marcher_id,
            ]),
        );
        await waitFor(() =>
            expect(screen.getByTestId("prop-model-row")).toHaveTextContent(
                "Crate",
            ),
        );

        // One undo: the old prop, still in the panel
        await performUndo(db);
        await refreshAfterUndo();
        expect(await getItems({ db })).toEqual([
            expect.objectContaining({ id: old!.id, model: null }),
        ]);
        await waitFor(() =>
            expect(screen.getByTestId("prop-model-row")).toHaveTextContent(
                "Plain block",
            ),
        );
    });

    it("gives the new prop the old one's hidden and name settings, even when the panel closes before the save ends", async ({
        db,
        marchersAndPages,
    }) => {
        expect(marchersAndPages).toBeDefined();
        const crate = await storeModel(
            db,
            "Crate",
            { width: 0.5, depth: 0.4, height: 1 },
            1,
        );
        const [old] = await createItems({
            db,
            newItems: [box(await firstBeat(db))],
        });
        hideAndName(old!.id);
        await setUpFeature(<SidebarModal />, PAGE, []);

        await replaceFromEditPanel(db, "Crate");
        // Closed at once: the picker is gone before the replace resolves
        act(() => {
            useSidebarModalStore
                .getState()
                .setContent(<PropListContents />, "props");
        });

        await waitFor(async () =>
            expect((await getItems({ db }))[0]!.model).toBe(crate),
        );
        const [replaced] = await getItems({ db });
        await waitFor(() =>
            expect(displaySettings()).toEqual({
                hiddenPropIds: { [old!.id]: true, [replaced!.id]: true },
                propNameOverrides: { [old!.id]: true, [replaced!.id]: true },
            }),
        );
    });

    it("after an undo, a later prop that gets the new prop's id doesn't take its settings", async ({
        db,
        marchersAndPages,
    }) => {
        expect(marchersAndPages).toBeDefined();
        const crate = await storeModel(
            db,
            "Crate",
            { width: 0.5, depth: 0.4, height: 1 },
            1,
        );
        const beat = await firstBeat(db);
        const [old] = await createItems({ db, newItems: [box(beat)] });
        hideAndName(old!.id);
        await setUpFeature(<SidebarModal />, PAGE, []);

        await replaceFromEditPanel(db, "Crate");
        await waitFor(async () =>
            expect((await getItems({ db }))[0]!.model).toBe(crate),
        );
        const [replaced] = await getItems({ db });
        await waitFor(() =>
            expect(displaySettings().hiddenPropIds[replaced!.id]).toBe(true),
        );

        await performUndo(db);
        await refreshAfterUndo();
        // The old prop keeps its own; the undone prop's are gone
        await waitFor(() =>
            expect(displaySettings()).toEqual({
                hiddenPropIds: { [old!.id]: true },
                propNameOverrides: { [old!.id]: true },
            }),
        );
        // SQLite hands the freed id to the next prop
        const [later] = await createItems({
            db,
            newItems: [box(beat, { name: "Ramp", home: [200, 100] })],
        });
        expect(later!.id).toBe(replaced!.id);
        expect(displaySettings().hiddenPropIds[later!.id]).toBeUndefined();
        expect(displaySettings().propNameOverrides[later!.id]).toBeUndefined();
    });

    it("can't pick the model a prop already wears, and goes back without a change", async ({
        db,
        marchersAndPages,
    }) => {
        expect(marchersAndPages).toBeDefined();
        const crate = await storeModel(
            db,
            "Crate",
            { width: 0.5, depth: 0.4, height: 1 },
            1,
        );
        await storeModel(db, "Tower", { width: 1, depth: 1, height: 3 }, 2);
        await createItems({
            db,
            newItems: [box(await firstBeat(db), { model: crate })],
        });
        await setUpFeature(<SidebarModal />, PAGE, []);
        await act(async () => openItemEditor((await getItems({ db }))[0]!));

        const row = await screen.findByTestId("prop-model-row");
        await waitFor(() => expect(row).toHaveTextContent("Crate"));
        fireEvent.click(
            within(row).getByRole("button", {
                name: "Replace with a 3D prop…",
            }),
        );
        const picker = await screen.findByTestId("prop-replace");
        expect(
            within(picker).getByRole("button", { name: /Crate/ }),
        ).toBeDisabled();
        expect(
            within(picker).getByRole("button", { name: /Tower/ }),
        ).toBeEnabled();

        fireEvent.click(within(picker).getByRole("button", { name: "Cancel" }));
        expect(await screen.findByTestId("prop-model-row")).toBeTruthy();
        expect((await getItems({ db }))[0]!.model).toBe(crate);
    });

    it("counts only the selected props the picked model changes, and says which stay", async ({
        db,
        marchersAndPages,
    }) => {
        expect(marchersAndPages).toBeDefined();
        const crate = await storeModel(
            db,
            "Crate",
            { width: 0.5, depth: 0.4, height: 1 },
            1,
        );
        await storeModel(db, "Tower", { width: 1, depth: 1, height: 3 }, 2);
        const beat = await firstBeat(db);
        const props = await createItems({
            db,
            newItems: [
                box(beat),
                box(beat, { name: "Ramp", home: [200, 100], model: crate }),
                box(beat, { name: "Riser", home: [300, 100] }),
            ],
        });
        await setUpFeature(<SidebarModal />, PAGE, []);
        act(() => {
            probed().setSelectedMarchers(
                probed().marchers!.filter((m) =>
                    props.some((p) => p.marcher_id === m.id),
                ),
            );
        });
        act(() => {
            useSidebarModalStore
                .getState()
                .setContent(<PropListContents />, "props");
            useSidebarModalStore.getState().setOpen(true);
        });
        fireEvent.click(
            await screen.findByRole("button", {
                name: "Replace with a 3D prop…",
            }),
        );
        const picker = await screen.findByTestId("prop-replace");
        expect(picker).toHaveTextContent("3 selected props");

        fireEvent.click(within(picker).getByRole("button", { name: /Tower/ }));
        expect(picker).toHaveTextContent("3 selected props");
        expect(picker).not.toHaveTextContent("already");

        // Ramp already wears Crate
        fireEvent.click(within(picker).getByRole("button", { name: /Crate/ }));
        expect(picker).toHaveTextContent("2 selected props");
        expect(picker).toHaveTextContent(
            "1 selected prop already wears it and stays as it is.",
        );
        fireEvent.click(
            within(picker).getByRole("button", { name: "Replace" }),
        );

        await waitFor(async () =>
            expect((await getItems({ db })).map((i) => i.model)).toEqual([
                crate,
                crate,
                crate,
            ]),
        );
        // Ramp is the same item; the other two are new
        const ids = (await getItems({ db })).map((i) => i.id);
        expect(ids).toContain(props[1]!.id);
        expect(ids).not.toContain(props[0]!.id);
        expect(ids).not.toContain(props[2]!.id);
    });

    it("replaces every selected prop in one step from the props list", async ({
        db,
        marchersAndPages,
    }) => {
        expect(marchersAndPages).toBeDefined();
        const crate = await storeModel(
            db,
            "Crate",
            { width: 0.5, depth: 0.4, height: 1 },
            1,
        );
        const beat = await firstBeat(db);
        const props = await createItems({
            db,
            newItems: [
                box(beat),
                box(beat, { name: "Ramp", home: [200, 100] }),
            ],
        });
        await setUpFeature(<SidebarModal />, PAGE, []);
        act(() => {
            probed().setSelectedMarchers(
                probed().marchers!.filter((m) =>
                    props.some((p) => p.marcher_id === m.id),
                ),
            );
        });
        act(() => {
            useSidebarModalStore
                .getState()
                .setContent(<PropListContents />, "props");
            useSidebarModalStore.getState().setOpen(true);
        });

        fireEvent.click(
            await screen.findByRole("button", {
                name: "Replace with a 3D prop…",
            }),
        );
        const picker = await screen.findByTestId("prop-replace");
        expect(picker).toHaveTextContent("2 selected props");
        fireEvent.click(within(picker).getByRole("button", { name: /Crate/ }));
        fireEvent.click(
            within(picker).getByRole("button", { name: "Replace" }),
        );

        await waitFor(async () =>
            expect((await getItems({ db })).map((i) => i.model)).toEqual([
                crate,
                crate,
            ]),
        );
        await performUndo(db);
        expect((await getItems({ db })).map((i) => i.model)).toEqual([
            null,
            null,
        ]);
    });
});
