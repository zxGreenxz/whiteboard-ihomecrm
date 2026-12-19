// Loaded into Playwright and its Node workers only. Management SQL must explicitly name the TEST project.
const appOrigin = 'http://127.0.0.1:5197';
const project = 'hzulujxgonszuleqticb';
const testOrigin = 'https://'+project+'.supabase.co';
const original = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  if (url.hostname === 'api.supabase.com' && (url.protocol !== 'https:' || !url.pathname.startsWith('/v1/projects/'+project+'/'))) {
    throw new Error('TEST fleet refused a management request outside the TEST project');
  }
  if ((url.hostname.endsWith('.supabase.co') && url.origin !== testOrigin) || url.hostname.endsWith('.vercel.app') || url.hostname === 'chillhome.io.vn' || url.hostname.endsWith('.chillhome.io.vn')) {
    throw new Error('TEST fleet refused an external CRM deployment');
  }
  const options = url.origin === testOrigin || url.origin === appOrigin || url.hostname === 'api.supabase.com' ?
    {...init,redirect:'error'} : init;
  return original.call(globalThis,input,options);
};
