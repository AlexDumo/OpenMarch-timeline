import { useQuery } from "@tanstack/react-query";
import { useTranslate } from "@tolgee/react";
import * as Form from "@radix-ui/react-form";
import {
    Select,
    SelectContent,
    SelectGroup,
    SelectItem,
    SelectLabel,
    SelectSeparator,
    SelectTriggerButton,
} from "@openmarch/ui";
import { cameraCutsQueryOptions } from "@/hooks/queries/useCameraCuts";
import { useVenueCameraNames } from "@/cameraLane/useVenueCameraNames";
import type { Picture3d } from "./exportVideo3d";

/** What the video shows: the 2D field, or the 3D View filmed (fork #1522). */
export type VideoPicture = { readonly kind: "field" } | Picture3d;

export const FIELD_PICTURE: VideoPicture = { kind: "field" };

const valueOf = (picture: VideoPicture) =>
    picture.kind === "camera" ? `camera:${picture.cameraId}` : picture.kind;

function pictureOf(value: string): VideoPicture {
    if (value.startsWith("camera:"))
        return { kind: "camera", cameraId: value.slice("camera:".length) };
    return value === "director" ? { kind: "director" } : FIELD_PICTURE;
}

/**
 * The Export video dialog's Picture choice: the 2D field, as before, or the 3D View filmed by the
 * Director cameras lane or by one of the venue's cameras throughout.
 */
export default function PictureChoice({
    value,
    onChange,
    className,
}: {
    value: VideoPicture;
    onChange: (picture: VideoPicture) => void;
    className?: string;
}) {
    const { t } = useTranslate();
    const { cameras } = useVenueCameraNames(true);
    const { data: cuts } = useQuery(cameraCutsQueryOptions());
    const hasCuts = (cuts?.length ?? 0) > 0;
    const label =
        value.kind === "field"
            ? t("exportCoordinates.videoPictureField")
            : value.kind === "director"
              ? t("cameraLane.name")
              : (cameras?.find((c) => c.id === value.cameraId)?.name ??
                t("cameraLane.missingCamera"));

    return (
        <Form.Field
            name="picture"
            className={`flex w-full items-center justify-between gap-12 ${className ?? ""}`}
        >
            <Form.Label className="text-body">
                {t("exportCoordinates.videoPicture")}
            </Form.Label>
            <Select
                value={valueOf(value)}
                onValueChange={(next) => onChange(pictureOf(next))}
            >
                <SelectTriggerButton
                    label={label}
                    className="w-[14rem] whitespace-nowrap"
                    data-testid="video-picture"
                />
                <SelectContent>
                    <SelectItem value="field">
                        {t("exportCoordinates.videoPictureField")}
                    </SelectItem>
                    <SelectItem value="director" disabled={!hasCuts}>
                        {hasCuts
                            ? t("cameraLane.name")
                            : t("exportCoordinates.videoPictureNoCuts")}
                    </SelectItem>
                    {cameras && cameras.length > 0 && (
                        <>
                            <SelectSeparator />
                            <SelectGroup>
                                <SelectLabel>
                                    {t("exportCoordinates.videoPictureCamera")}
                                </SelectLabel>
                                {cameras.map((camera) => (
                                    <SelectItem
                                        key={camera.id}
                                        value={`camera:${camera.id}`}
                                    >
                                        {camera.name}
                                    </SelectItem>
                                ))}
                            </SelectGroup>
                        </>
                    )}
                </SelectContent>
            </Select>
        </Form.Field>
    );
}
