import baseConfig from "@openmarch/config/tsup";

export default {
    ...baseConfig,
    splitting: true,
    tsconfig: "tsconfig.build.json",
};
