import baseConfig from "@openmarch/config/tsup";

const tsupConfig = {
    ...baseConfig,
    entry: [
        "src/index.ts",
        "src/components/index.ts",
        "src/components/base/*.ts",
        "src/components/base/*.tsx",
    ],
    bundle: false,
    tsconfig: "tsconfig.build.json",
};

export default tsupConfig;
