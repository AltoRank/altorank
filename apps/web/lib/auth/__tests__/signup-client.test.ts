import { describe, expect, it } from "vitest";
import { browserLanguage, readSignupClient, signupClientContext, signupDevice } from "../signup-client";

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";
const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const ANDROID_PHONE = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";
const ANDROID_TABLET = "Mozilla/5.0 (Linux; Android 14; SM-X710) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
const IPAD = "Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
const INSTAGRAM = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/22A3354 Instagram 355.0.0.31.108";
const LINKEDIN = `${ANDROID_PHONE} LinkedInApp`;
const ANDROID_WEBVIEW = "Mozilla/5.0 (Linux; Android 14; Pixel 8; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/131.0.0.0 Mobile Safari/537.36";
const IOS_WEBVIEW = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148";

describe("the device a signup arrived on", () => {
  it.each([
    [IPHONE, { device: "phone" }],
    [MAC, { device: "desktop" }],
    [ANDROID_PHONE, { device: "phone" }],
    [ANDROID_TABLET, { device: "tablet" }],
    [IPAD, { device: "tablet" }],
    [INSTAGRAM, { device: "phone", inApp: "instagram" }],
    [LINKEDIN, { device: "phone", inApp: "linkedin" }],
    [ANDROID_WEBVIEW, { device: "phone", inApp: "other" }],
    [IOS_WEBVIEW, { device: "phone", inApp: "other" }],
  ])("reads %s", (ua, expected) => {
    expect(signupDevice(ua)).toEqual(expected);
  });

  it("says nothing for a missing or absurd header", () => {
    expect(signupDevice(null)).toEqual({});
    expect(signupDevice("  ")).toEqual({});
    expect(signupDevice("x".repeat(1001))).toEqual({});
  });
});

describe("the language the browser asks for", () => {
  it.each([
    ["it-IT,it;q=0.9,en;q=0.8", "it-IT"],
    ["en;q=0.5, pt-br;q=0.9", "pt-BR"],
    ["EN", "en"],
    ["zh-hant-tw", "zh-Hant-TW"],
    ["*, de;q=0.7", "de"],
  ])("reads %s as %s", (header, expected) => {
    expect(browserLanguage(header)).toBe(expected);
  });

  it("keeps the header's order on a tie and drops what is not a language", () => {
    expect(browserLanguage("fr, en")).toBe("fr");
    expect(browserLanguage("<script>, en;q=2, ;q=1")).toBeUndefined();
    expect(browserLanguage(null)).toBeUndefined();
  });
});

describe("the signup event's client facts", () => {
  const headers = (h: Record<string, string>) => ({ get: (name: string) => h[name] ?? null });

  it("takes all three from the request", () => {
    expect(signupClientContext(headers({ "user-agent": INSTAGRAM, "accept-language": "tr-TR,tr;q=0.9" }))).toEqual({
      device: "phone",
      inApp: "instagram",
      lang: "tr-TR",
    });
  });

  it("leaves out what the request did not say", () => {
    expect(signupClientContext(headers({}))).toEqual({});
  });

  it("reads a stored event back, dropping anything off the lists", () => {
    expect(readSignupClient({ device: "phone", inApp: "instagram", lang: "tr-TR" })).toEqual({ device: "phone", inApp: "instagram", lang: "tr-TR" });
    expect(readSignupClient({ device: "fridge", inApp: "<b>", lang: "not a language" })).toEqual({});
    expect(readSignupClient(null)).toEqual({});
  });
});
