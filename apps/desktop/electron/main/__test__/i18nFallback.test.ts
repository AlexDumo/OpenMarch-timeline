// @vitest-environment node
// cspell:words Dans deux
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setMainLanguage, setMainTranslationsForTest, t } from "../i18n";

beforeEach(() => {
    // Language files of the test's own, so a translation pull can't change what it checks
    setMainTranslationsForTest({
        en: { test: { both: "In both", englishOnly: "Only in English" } },
        fr: { test: { both: "Dans les deux" } },
    });
});

afterEach(() => {
    setMainTranslationsForTest(null);
    setMainLanguage("en");
});

describe("main-process translations", () => {
    it("falls back to English for a key the language lacks", () => {
        setMainLanguage("fr");
        expect(t("test.both")).toBe("Dans les deux");
        expect(t("test.englishOnly")).toBe("Only in English");
    });
});
