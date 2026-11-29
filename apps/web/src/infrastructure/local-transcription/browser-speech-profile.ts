export async function supportsLocalSpeechCapture(): Promise<boolean> {
  const eligible =
    globalThis.isSecureContext === true &&
    typeof AudioContext === "function" &&
    typeof Worker === "function" &&
    typeof WebAssembly === "object" &&
    "gpu" in navigator &&
    /\b(?:Chrome|Chromium|Edg)\//.test(navigator.userAgent) &&
    !/Android|Mobile|iPhone|iPad/.test(navigator.userAgent);
  if (!eligible) return false;
  const { gpu } = navigator as Navigator & {
    readonly gpu?: {
      requestAdapter(): Promise<{ readonly info: { readonly isFallbackAdapter: boolean } } | null>;
    };
  };
  try {
    const adapter = await gpu?.requestAdapter();
    return adapter != null && !adapter.info.isFallbackAdapter;
  } catch {
    return false;
  }
}
