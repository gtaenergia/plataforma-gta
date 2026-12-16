import { describe, expect, it } from "vitest";
import { plataformaInstalavel } from "@/lib/pwa/instalacao";

const UA = {
  androidChrome:
    "Mozilla/5.0 (Linux; Android 14; SM-A546B) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
  androidSamsung:
    "Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36",
  iphoneSafari:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
  iphoneChrome:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1",
  iphoneInstagram:
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Instagram 357.0.0.25.101",
  ipadComoMac:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
  windowsChrome:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
};

describe("plataformaInstalavel", () => {
  it("Android, em qualquer navegador", () => {
    expect(plataformaInstalavel(UA.androidChrome, 5)).toBe("android");
    expect(plataformaInstalavel(UA.androidSamsung, 5)).toBe("android");
  });

  it("iPhone separa o Safari dos outros navegadores", () => {
    expect(plataformaInstalavel(UA.iphoneSafari, 5)).toBe("iphone-safari");
    expect(plataformaInstalavel(UA.iphoneChrome, 5)).toBe("iphone-outro");
    expect(plataformaInstalavel(UA.iphoneInstagram, 5)).toBe("iphone-outro");
  });

  it("iPad que se apresenta como Mac é reconhecido pelo toque; o Mac de verdade não", () => {
    expect(plataformaInstalavel(UA.ipadComoMac, 5)).toBe("iphone-safari");
    expect(plataformaInstalavel(UA.ipadComoMac, 0)).toBeNull();
  });

  it("computador não mostra o item", () => {
    expect(plataformaInstalavel(UA.windowsChrome, 0)).toBeNull();
  });
});
