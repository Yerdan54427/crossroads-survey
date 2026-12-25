// A portable, vehicle-only page. Do not import the full site, survey CSVs or machine settings.
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { build } from 'vite'

const local = process.argv.includes('--local')
const { output } = await build({
  configFile:'vite.control.config.ts', mode:local?'local-v5':'vehicle', base:'./', publicDir:false,
  plugins:[{
    name:'vehicle-only', enforce:'pre',
    resolveId(source) { if (source.endsWith('/FridayControl.vue')) return '\0no-friday' },
    load(id) { if (id==='\0no-friday') return 'export default {}' },
  }],
  build:{
    write:false, copyPublicDir:false, modulePreload:false, cssCodeSplit:false, assetsInlineLimit:Infinity,
    rollupOptions:{ input:'control.html', output:{inlineDynamicImports:true, format:'iife'} },
  },
})
const html = output.find(a=>a.fileName==='control.html').source
const code = output.find(a=>a.type==='chunk').code
const css = output.find(a=>a.fileName.endsWith('.css')).source
const blocked = code.match(/friday-l5-v1|nl_connection\.local|BEGIN OPENSSH|traffic-root|virtual:friday-replay/i)
if (output.length !== 3 || blocked)
  throw Error('独立入口包含额外资源，请核查构建清单。'+(blocked?.[0] ?? output.map(a=>a.fileName).join(', ')))
const icons = await readFile('public/media/traffic-icons.png','base64')
const styles = css.replace(/(?:\.\.\/|\.\/|\/)media\/traffic-icons\.png/g,()=> 'data:image/png;base64,'+icons)
const page = html.replace(/<script[^>]*src="[^"]+\.js"[^>]*><\/script>/,'')
  .replace(/<link[^>]*href="[^"]+\.css"[^>]*>/,()=>'<style>'+styles+'</style>')
  .replaceAll('公常路 × 光侨路 · 智能配时回放','公常路 × 光侨路 · 车流与智能配时')
  .replace('</body>',()=>local
    ? '<script src="./assets/control.js"></script></body>'
    : '<script>'+code.replace(/<\/script/gi,'<\\/script')+'</script></body>')
const dest = local?'dist/v5':'dist/vehicle'
await mkdir(dest,{recursive:true})
if (local) {
  // The local bridge permits only same-origin scripts. Keep its JS external.
  await mkdir(dest+'/assets',{recursive:true})
  await writeFile(dest+'/assets/control.js', code)
}
await writeFile(dest+'/index.html', page)
console.log(local?'已生成本机第五轮页面':'已生成独立演示', dest+'/index.html')
