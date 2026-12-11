// The bridge exposed by the preload script, or by mock.ts in the preview build.
interface Window {
  elditron?: import('../shared/api.ts').Api;
}
