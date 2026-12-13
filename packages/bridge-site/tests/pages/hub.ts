const hub = document.querySelector<HTMLMetaElement>('meta[name="hub"]');
if (!hub?.content) throw new Error("the test server did not supply a bridge hub");
export const hubOrigin = hub.content;
