import { describe, expect, it } from "vitest";

import { openSecret, sealSecret } from "../src/modules/onboarding/mfa/secret-box.js";
import {
  currentStep,
  generateSecret,
  matchStep,
  otpauthUri,
  totpAt,
} from "../src/modules/onboarding/mfa/totp.js";

/** Clave de los vectores del RFC 6238 (SHA-1): "12345678901234567890" en base32. */
const RFC_SECRET = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";

describe("totp (RFC 6238, SHA-1, 6 dígitos, 30 s)", () => {
  it.each([
    [59, "287082"],
    [1111111109, "081804"],
    [1111111111, "050471"],
    [1234567890, "005924"],
    [2000000000, "279037"],
  ])("en T=%i da %s", (t, code) => {
    expect(totpAt(RFC_SECRET, currentStep(t * 1000))).toBe(code);
  });

  it("acepta el paso anterior y el siguiente, no dos más allá", () => {
    const now = 1234567890 * 1000;
    const step = currentStep(now);
    expect(matchStep(RFC_SECRET, totpAt(RFC_SECRET, step), now)).toBe(step);
    expect(matchStep(RFC_SECRET, totpAt(RFC_SECRET, step - 1), now)).toBe(step - 1);
    expect(matchStep(RFC_SECRET, totpAt(RFC_SECRET, step + 1), now)).toBe(step + 1);
    expect(matchStep(RFC_SECRET, totpAt(RFC_SECRET, step - 2), now)).toBeNull();
  });

  it("rechaza códigos mal formados", () => {
    const now = 59_000;
    for (const bad of ["", "28708", "2870822", "abcdef", " 287082"]) {
      expect(matchStep(RFC_SECRET, bad, now)).toBeNull();
    }
  });

  it("genera claves de 20 bytes en base32, distintas cada vez", () => {
    const a = generateSecret();
    expect(a).toMatch(/^[A-Z2-7]{32}$/);
    expect(generateSecret()).not.toBe(a);
  });

  it("arma el otpauth URI con emisor y cuenta", () => {
    expect(otpauthUri("ABC", "ana@nutreitor.com")).toBe(
      "otpauth://totp/Nutreitor%3Aana%40nutreitor.com?secret=ABC&issuer=Nutreitor&algorithm=SHA1&digits=6&period=30",
    );
  });
});

describe("secret-box (AES-256-GCM, AAD = usuario)", () => {
  const KEY = "k".repeat(32);
  const USER = "11111111-1111-1111-1111-111111111111";

  it("cifra y descifra", () => {
    const sealed = sealSecret(KEY, USER, RFC_SECRET);
    expect(sealed).toMatch(/^v1:[\w-]+:[\w-]+:[\w-]+$/);
    expect(sealed).not.toContain(RFC_SECRET);
    expect(openSecret(KEY, USER, sealed)).toBe(RFC_SECRET);
  });

  it("no descifra copiado a otro usuario", () => {
    const sealed = sealSecret(KEY, USER, RFC_SECRET);
    expect(() => openSecret(KEY, "22222222-2222-2222-2222-222222222222", sealed)).toThrow();
  });

  it("no descifra con otra llave ni con un formato desconocido", () => {
    const sealed = sealSecret(KEY, USER, RFC_SECRET);
    expect(() => openSecret("x".repeat(32), USER, sealed)).toThrow();
    expect(() => openSecret(KEY, USER, sealed.replace(/^v1/, "v9"))).toThrow();
  });
});
