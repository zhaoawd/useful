/* ============================================================
   kolar 控制台 · Claude Task Runner board
   - 实时读取 /api/system /api/tasks /api/projects /api/keepalive
   - 离线（无后端）时回退到本地快照演示数据，UI 完全一致
   ============================================================ */

/* ---------- Spectrum 2 workflow icon paths ---------- */
const ICONS = {
  home:"m17.13086,5.73438L11.38086,1.26172c-.8125-.63086-1.94922-.63184-2.76172.00098L2.86914,5.73438h-.00098c-.54395.42285-.86816,1.08691-.86816,1.77637v8.23926c0,1.24023,1.00977,2.25,2.25,2.25h11.5c1.24023,0,2.25-1.00977,2.25-2.25V7.51074c0-.68945-.32422-1.35352-.86914-1.77637Zm-5.63086,10.76562h-3v-4.75c0-.41309.33691-.75.75-.75h1.5c.41309,0,.75.33691.75.75v4.75Zm5-.75c0,.41309-.33691.75-.75.75h-2.75v-4.75c0-1.24023-1.00977-2.25-2.25-2.25h-1.5c-1.24023,0-2.25,1.00977-2.25,2.25v4.75h-2.75c-.41309,0-.75-.33691-.75-.75V7.51074c0-.22949.1084-.45117.28906-.59277l5.75-4.4707c.27246-.21191.65137-.20898.92188-.00098l5.74902,4.47168c.18164.1416.29004.36328.29004.59277v8.23926Z",
  folder:"m16.75,5h-5.96387c-.21777,0-.42383-.09473-.56689-.25879l-1.70361-1.96484c-.42773-.49316-1.04736-.77637-1.7002-.77637h-3.56543c-1.24072,0-2.25,1.00977-2.25,2.25v10.5c0,1.24023,1.00928,2.25,2.25,2.25h13.5c1.24072,0,2.25-1.00977,2.25-2.25v-7.5c0-1.24023-1.00928-2.25-2.25-2.25ZM3.25,3.5h3.56543c.21777,0,.42383.09473.56689.25879l1.07617,1.24121H2.5v-.75c0-.41309.33643-.75.75-.75Zm14.25,11.25c0,.41309-.33643.75-.75.75H3.25c-.41357,0-.75-.33691-.75-.75V6.5h14.25c.41357,0,.75.33691.75.75v7.5Z",
  bell:"m17.78613,12.67578c-.16846-.30859-.34082-.60742-.51123-.90234-.82666-1.43457-1.54102-2.67285-1.54102-4.62012,0-3.11914-2.5376-5.65723-5.65723-5.65723s-5.65723,2.53809-5.65723,5.65723c0,1.7666-.75879,3.04883-1.56201,4.40527-.22021.37207-.44141.74609-.64941,1.13086-.37598.69629-.35693,1.52051.05078,2.2041.41211.69043,1.13672,1.10254,1.93848,1.10254h3.05225c0,1.5166,1.2334,2.75,2.75,2.75s2.75-1.2334,2.75-2.75h3.05518c.80322,0,1.52783-.41309,1.93896-1.10547.40771-.6875.42383-1.51562.04248-2.21484Zm-7.78662,4.57031c-.68945,0-1.25-.56055-1.25-1.25h2.5c0,.68945-.56055,1.25-1.25,1.25Zm6.4541-3.12109c-.06641.11133-.26221.37109-.64893.37109H4.19727c-.26855,0-.51172-.13867-.65039-.37109-.06445-.1084-.19531-.39551-.01855-.72266.19824-.36816.40967-.72461.61963-1.0791.87109-1.4707,1.77148-2.99219,1.77148-5.16992,0-2.25391,1.90381-4.15723,4.15723-4.15723s4.15723,1.90332,4.15723,4.15723c0,2.34863.88525,3.88379,1.7417,5.36914.16455.28516.33057.57324.49365.87207.18066.33105.04932.62109-.01562.73047Z",
  send:"M14.52734,7.4668l-4.00293-3.99707c-.29395-.29395-.76855-.29199-1.06055,0l-3.99707,3.99707c-.29297.29297-.29297.76758,0,1.06055.14648.14648.33789.21973.53027.21973s.38379-.07324.53027-.21973l2.72363-2.72363v9.94629c0,.41406.33594.75.75.75s.75-.33594.75-.75V5.81616l2.71582,2.71118c.29395.29395.76855.29199,1.06055,0,.29297-.29297.29297-.76855,0-1.06055Z",
  copy:"m11.75,18h-7.5c-1.24023,0-2.25-1.00977-2.25-2.25v-7.5c0-1.24023,1.00977-2.25,2.25-2.25.41406,0,.75.33594.75.75s-.33594.75-.75.75c-.41309,0-.75.33691-.75.75v7.5c0,.41309.33691.75.75.75h7.5c.41309,0,.75-.33691.75-.75,0-.41406.33594-.75.75-.75s.75.33594.75.75c0,1.24023-1.00977,2.25-2.25,2.25Zm4-4h-7.5c-1.24023,0-2.25-1.00977-2.25-2.25v-7.5c0-1.24023,1.00977-2.25,2.25-2.25h7.5c1.24023,0,2.25,1.00977,2.25,2.25v7.5c0,1.24023-1.00977,2.25-2.25,2.25Zm-7.5-12.5c-.41309,0-.75.33691-.75.75v7.5c0,.41309.33691.75.75.75h7.5c.41309,0,.75-.33691.75-.75V4.25c0-.41309-.33691-.75-.75-.75h-7.5Z",
  edit:"m17.78076,1.75684c-1.27197-1.04102-3.22705-.89844-4.4502.32324L3.07764,12.33398c-.32031.31934-.55859.7168-.68896,1.15039l-1.38428,4.58398c-.08008.26465-.00781.55176.1875.74707.14258.14258.33447.21973.53027.21973.07227,0,.14551-.01074.2168-.03223l4.58252-1.38379c.43359-.12988.83154-.36816,1.15088-.68848,0,0,10.16846-10.16797,10.35547-10.35547.64795-.64746.99316-1.54492.94775-2.45996-.0459-.91504-.48145-1.77539-1.19482-2.3584ZM2.84473,17.16309l.97998-3.24609c.02716-.09033.06714-.17578.11377-.25732l2.40869,2.40918c-.08154.04639-.16718.08643-.25781.11377l-3.24463.98047Zm14.12158-11.64746c-.15472.15552-7.09985,7.1001-9.52545,9.52588l-2.47461-2.4751L14.39111,3.14062c.38623-.38672.896-.58594,1.38965-.58594.38086,0,.75244.11914,1.05029.3623.3916.32129.62109.77246.646,1.27246.0249.49316-.16113.97656-.51074,1.32617Z",
  add:"m16.25,9.25h-5.5V3.75c0-.41406-.33594-.75-.75-.75s-.75.33594-.75.75v5.5H3.75c-.41406,0-.75.33594-.75.75s.33594.75.75.75h5.5v5.5c0,.41406.33594.75.75.75s.75-.33594.75-.75v-5.5h5.5c.41406,0,.75-.33594.75-.75s-.33594-.75-.75-.75Z",
  download:"m13.53027,9.42676c-.29199-.29199-.7666-.29395-1.06055,0l-1.7168,1.71411V2.75c0-.41406-.33594-.75-.75-.75s-.75.33594-.75.75v8.39941l-1.72266-1.72266c-.29297-.29297-.76758-.29297-1.06055,0s-.29297.76758,0,1.06055l2.99805,2.99805c.14648.14648.33789.21973.53027.21973.19141,0,.38379-.07324.53027-.21973l3.00195-2.99805c.29297-.29199.29297-.76758,0-1.06055Zm2.71973,4.32324c-.41406,0-.75.33594-.75.75v1.5c0,.41309-.33691.75-.75.75H5.25c-.41309,0-.75-.33691-.75-.75v-1.5c0-.41406-.33594-.75-.75-.75s-.75.33594-.75.75v1.5c0,1.24023,1.00928,2.25,2.25,2.25h9.5c1.24072,0,2.25-1.00977,2.25-2.25v-1.5c0-.41406-.33594-.75-.75-.75Z",
  play:"M6.30225,2.96094c-.24316-.14844-.5459-.15527-.79688-.0166-.25.13672-.40527.39941-.40527.68457v12.71387c0,.28516.15527.54785.40527.68457.11719.06445.24609.09668.375.09668.14062,0,.28125-.03906.40918-.11328l10.69434-6.35693c.24023-.14258.3877-.40137.3877-.68066s-.14746-.53809-.3877-.68066L6.30225,2.96094Z",
  user:"m10,11.25c-2.61914,0-4.75-2.24316-4.75-5S7.38086,1.25,10,1.25s4.75,2.24316,4.75,5-2.13086,5-4.75,5Zm0-8.5c-1.79199,0-3.25,1.57031-3.25,3.5s1.45801,3.5,3.25,3.5,3.25-1.57031,3.25-3.5-1.45801-3.5-3.25-3.5Zm6.75,15.5c-.41406,0-.75-.33594-.75-.75,0-2.89941-2.35059-5.25-5.25-5.25h-1.5c-2.89941,0-5.25,2.35059-5.25,5.25,0,.41406-.33594.75-.75.75s-.75-.33594-.75-.75c0-3.72656,3.02344-6.75,6.75-6.75h1.5c3.72656,0,6.75,3.02344,6.75,6.75,0,.41406-.33594.75-.75.75Z",
  pin:"M14.30664,8.09277l-2.39941-2.39941.62695-2.93848.79785-.79785c.29297-.29297.29297-.76758,0-1.06055s-.76855-.29297-1.06152,0l-.79785.79785-2.93848.62695-2.39941-2.39941c-.29297-.29297-.76758-.29297-1.06055,0s-.29297.76758,0,1.06055l2.39941,2.39941-.62695,2.93848-.79785.79785c-.29297.29297-.29297.76855,0,1.06152.14648.14648.33887.21973.53027.21973s.38379-.07324.53027-.21973l.79785-.79785,2.93848-.62695,2.39941,2.39941c.14648.14648.33887.21973.53027.21973s.38379-.07324.53027-.21973c.29297-.29297.29297-.76758,0-1.06055Z",
  trash:"m16.5,4h-3.25v-.75c0-1.24023-1.00977-2.25-2.25-2.25h-2c-1.24023,0-2.25,1.00977-2.25,2.25v.75h-3.25c-.41406,0-.75.33594-.75.75s.33594.75.75.75h.55273l.71875,11.27246c.07227,1.18164,1.05566,2.10645,2.23926,2.10645h6.47852c1.18359,0,2.16699-.9248,2.23926-2.10547l.71875-11.27344h.55273c.41406,0,.75-.33594.75-.75s-.33594-.75-.75-.75Zm-10.5-.75c0-.41309.33691-.75.75-.75h2c.41309,0,.75.33691.75.75v.75h-3.5v-.75Zm8.17773,13.42285c-.02441.39355-.35254.70215-.74707.70215h-6.47852c-.39453,0-.72266-.30859-.74707-.70312l-.71094-11.17188h10.10254l-.71094,11.17285Z",
  refresh:"m17.24268,9.24927c-.39111.03051-.69287.36963-.69287.76172v.0083c-.00488.07568-.0625,1.00342-.51123,1.97852-.61475,1.33545-1.65967,2.18994-3.19531,2.61279-.16553.04565-.33203.06641-.49805.06641h-2.34521v-1.31836c0-.30371-.18311-.57764-.46436-.69385-.28076-.11621-.60449-.05225-.81982.16309l-3.24561,3.24561c-.29297.29297-.29297.76807,0,1.06104l3.24561,3.24561c.14648.14648.33887.21973.53027.21973.0957,0,.19238-.0083.28955-.05566.28125-.11621.46436-.39014.46436-.69385v-1.31836h2.34521c.31201,0,.62354-.03906.92627-.12354,4.5249-1.26025,4.93945-5.61768,4.95605-5.80273.00146-.01807.00244-.03613.00244-.05469v-.01807c0-.45264-.39111-.81104-.84473-.76123Zm-4.42041-2.4585h2.34521v1.31836c0,.30371.18311.57764.46436.69385.09717.04736.19385.05566.28955.05566.19141,0,.38379-.07324.53027-.21973l3.24561-3.24561c.29297-.29297.29297-.76807,0-1.06104l-3.24561-3.24561c-.21533-.21533-.53906-.2793-.81982-.16309-.28125.11621-.46436.39014-.46436.69385v1.31836h-2.34521c-.31201,0-.62354.03906-.92627.12354C7.36719,1.5354,6.95264,5.89282,6.93604,6.07788c-.00146.01807-.00244.03613-.00244.05469v.01807c0,.45264.39111.81104.84473.76123.39111-.03051.69287-.36963.69287-.76172v-.0083c.00488-.07568.0625-1.00342.51123-1.97852.61475-1.33545,1.65967-2.18994,3.19531-2.61279.16553-.04565.33203-.06641.49805-.06641Z"
};
function buildSprite(){
  const defs = document.getElementById('sprite');
  for (const [k,d] of Object.entries(ICONS)){
    const sym = document.createElementNS('http://www.w3.org/2000/svg','symbol');
    sym.id = 'i-'+k; sym.setAttribute('viewBox','0 0 20 20');
    const p = document.createElementNS('http://www.w3.org/2000/svg','path');
    p.setAttribute('d', d); sym.appendChild(p); defs.appendChild(sym);
  }
}
const $ = (id) => document.getElementById(id);
function iconSvg(name, cls=''){ return `<svg class="icon ${cls}"><use href="#i-${name}"/></svg>`; }
function esc(v){ return String(v ?? '').replace(/[&<>"']/g, (c)=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#039;'}[c])); }

/* ---------- State ---------- */
let MODE = 'live';                 // 'live' | 'demo'
let system = null, tasks = [], projects = [], runs = [], keepalive = { available:false, services:{} };
let loadError = null, lastLoadedAt = null;
let view = 'category', filter = 'all';
const homeTilde = (p) => String(p||'').replace(/^\/Users\/[^/]+/, '~');

const STATUS = {
  run:{label:'运行中',cls:'run'}, ok:{label:'正常',cls:'ok'},
  limit:{label:'额度待重置',cls:'limit'}, pending:{label:'待运行',cls:'pending'},
  warn:{label:'需关注',cls:'warn'}, err:{label:'异常',cls:'err'}, idle:{label:'已停用',cls:'idle'}
};

/* ---------- Task executors (engine presets) ---------- */
const EXECUTORS = {
  claude:{ label:'Claude Code', command:'claude --print "$TASK_PROMPT" --permission-mode auto',
    authCheckEnabled:true, authCheck:'claude auth status', authLogin:'claude' },
  codex:{ label:'Codex', command:'codex exec --sandbox workspace-write -c approval_policy=\'never\' "$TASK_PROMPT"',
    authCheckEnabled:true, authCheck:'codex login status', authLogin:'codex login' },
  custom:{ label:'自定义命令' }
};
const execLabel = (e)=> (EXECUTORS[e]?.label) || EXECUTORS.claude.label;
// run-history status (from /api/runs) → board status class
const RUN_STATUS = {
  success:{cls:'ok',label:'成功'}, failed:{cls:'err',label:'失败'},
  auth_failed:{cls:'warn',label:'登录失败'}, timeout:{cls:'err',label:'超时'},
  running:{cls:'run',label:'运行中'}, interrupted:{cls:'idle',label:'中断'}, unknown:{cls:'idle',label:'未知'}
};
// engine presets shared by project badges + engine status panel
const ENGINE_META = {
  claude:{label:'Claude', mono:'CC', cls:'cc'},
  codex:{label:'Codex', mono:'cx', cls:'cx'}
};
function relTime(iso){
  if(!iso) return '';
  const d=new Date(iso); if(isNaN(d)) return '';
  const s=(Date.now()-d.getTime())/1000;
  if(s<90) return '刚刚';
  if(s<3600) return Math.floor(s/60)+' 分钟前';
  if(s<86400) return Math.floor(s/3600)+' 小时前';
  if(s<86400*30) return Math.floor(s/86400)+' 天前';
  return runTime(iso);
}
// Render which engines (Claude / Codex) have touched a project, newest activity first.
function engineChips(engines){
  const eng = engines||[];
  if(!eng.length) return valText('—');
  const chips = eng.map(e=>{
    const m=ENGINE_META[e.engine]||{cls:'off',mono:e.engine};
    return `<span class="echip ${m.cls}" title="${esc(m.label||e.engine)} · ${esc(relTime(e.at))}">${esc(m.mono)}</span>`;
  }).join(' ');
  return `<span class="v">${chips} <span style="color:var(--muted)">最近 ${esc(relTime(eng[0].at))}</span></span>`;
}

/* ---------- Demo snapshot (mirrors data/*.json + keepalive sample) ---------- */
function demoData(){
  const now = Math.floor(Date.now()/1000);
  return {
    system:{ port:4321, runningCount:0, taskCount:2, enabledCount:1, projectCount:6,
      engines:{
        claude:{ activeProjects:6, lastActiveAt:new Date((now-40*60)*1000).toISOString(), taskCount:2 },
        codex:{ activeProjects:3, lastActiveAt:new Date((now-6*3600)*1000).toISOString(), taskCount:0 }
      } },
    tasks:[
      { id:'demo-autophone', name:'继续未完成', projectId:'p-autophone', projectName:'autophone',
        cwd:'/Users/kolar/github/autophone', resolvedCwd:'/Users/kolar/github/autophone',
        prompt:'继续未完成的计划',
        commandTemplate:'claude --print "$TASK_PROMPT" --permission-mode auto',
        authCheckEnabled:true, authCheckCommand:'claude auth status', authLoginCommand:'claude', authTimeoutSeconds:300,
        enabled:true, maxRuntimeMinutes:90, running:false,
        schedule:{type:'once',runAt:'2026-06-01T16:42:00.000Z'},
        lastStatus:'success', lastRunAt:'2026-06-01T16:42:11.176Z', lastLog:'2026-06-01T16-42-11-176Z--.log', nextRunAt:null },
      { id:'demo-pidata', name:'继续M3-M6', projectId:'p-pidata', projectName:'pi-data',
        cwd:'/Users/kolar/github/pi-data', resolvedCwd:'/Users/kolar/github/pi-data',
        prompt:'继续后面的几个阶段，完成一个后提交再进行下一个。\nM5 Web 双轴前端未做。\nM6 P0.5 工具未完整暴露：画像读取、DQ、静态 Join、冷表 profiling。\nM7 P1 执行器未做：test_join、dry_run、MySQL/StarRocks 活查执行器。',
        commandTemplate:'claude --print "$TASK_PROMPT" --permission-mode acceptEdits',
        authCheckEnabled:true, authCheckCommand:'claude auth status', authLoginCommand:'claude', authTimeoutSeconds:300,
        enabled:false, maxRuntimeMinutes:90, running:false,
        schedule:{type:'once',runAt:'2026-06-01T17:15:00.000Z'},
        lastStatus:'success', lastRunAt:'2026-06-02T03:09:15.407Z', lastLog:'2026-06-02T03-09-15-407Z--M3-M6.log', nextRunAt:null }
    ],
    projects:[
      { id:'p-home', name:'home', path:'/Users/kolar', notes:'Imported from Claude trusted projects', pinned:true,
        engines:[{engine:'claude',at:new Date((now-40*60)*1000).toISOString()}] },
      { id:'p-datage', name:'data_ge_new', path:'/Users/kolar/github/data_ge_new', notes:'Imported from Claude trusted projects', pinned:true,
        engines:[{engine:'codex',at:new Date((now-6*3600)*1000).toISOString()},{engine:'claude',at:new Date((now-9*3600)*1000).toISOString()}] },
      { id:'p-linear', name:'linear-manage', path:'/Users/kolar/github/linear-manage', notes:'Imported from Claude trusted projects', pinned:true,
        engines:[{engine:'claude',at:new Date((now-3*86400)*1000).toISOString()}] },
      { id:'p-multica', name:'multica', path:'/Users/kolar/github/multica', notes:'', pinned:true,
        engines:[{engine:'claude',at:new Date((now-2*86400)*1000).toISOString()},{engine:'codex',at:new Date((now-2.5*86400)*1000).toISOString()}] },
      { id:'p-pidata', name:'pi-data', path:'/Users/kolar/github/pi-data', notes:'', pinned:true,
        engines:[{engine:'claude',at:new Date((now-50*60)*1000).toISOString()}] },
      { id:'p-autophone', name:'autophone', path:'/Users/kolar/github/autophone', notes:'', pinned:true,
        engines:[{engine:'claude',at:new Date((now-40*60)*1000).toISOString()},{engine:'codex',at:new Date((now-13*3600)*1000).toISOString()}] }
    ],
    runs:[
      { file:'2026-06-02T03-09-15-407Z--M3-M6.log', startedAt:'2026-06-02T03:09:15.407Z', finishedAt:'2026-06-02T03:12:05.734Z',
        taskName:'继续M3-M6', cwd:'/Users/kolar/github/pi-data', reason:'scheduled', status:'success', exitCode:0, size:3616 },
      { file:'2026-06-01T17-15-11-394Z--M3-M6.log', startedAt:'2026-06-01T17:15:11.395Z', finishedAt:null,
        taskName:'继续M3-M6', cwd:'/Users/kolar/github/pi-data', reason:'scheduled', status:'interrupted', exitCode:null, size:762 },
      { file:'2026-06-01T16-42-11-176Z--.log', startedAt:'2026-06-01T16:42:11.178Z', finishedAt:'2026-06-01T16:47:47.465Z',
        taskName:'继续未完成', cwd:'/Users/kolar/github/autophone', reason:'scheduled', status:'success', exitCode:0, size:3033 }
    ],
    keepalive:{ available:true, logFile:'~/.local/var/log/keepalive-cc-codex.log', windowSeconds:18060,
      services:{
        claude:{ status:'err', exitCode:1, variant:'haiku', note:'403 Request not allowed', nextEpoch: now + 28*60,
          windowSeconds:18060, tokens:null, elapsedSeconds:3, lastSuccessAt:new Date((now-5*3600)*1000).toISOString(),
          stats:{count:6, ok:1, warn:0, err:5, failStreak:3, totalTokens:0, avgTokens:null, lastSuccessAt:new Date((now-5*3600)*1000).toISOString()},
          sessions:[
            { at:new Date((now-28*60)*1000).toISOString(), exitCode:1, elapsedSeconds:3, tokens:null, status:'err', note:'403 Request not allowed', reason:'retry', nextEpoch: now+2*60 },
            { at:new Date((now-58*60)*1000).toISOString(), exitCode:1, elapsedSeconds:4, tokens:null, status:'err', note:'403 Request not allowed', reason:'retry', nextEpoch: now-28*60 },
            { at:new Date((now-88*60)*1000).toISOString(), exitCode:124, elapsedSeconds:136, tokens:null, status:'warn', note:'超时 (124)', reason:'retry', nextEpoch: now-58*60 },
            { at:new Date((now-5*3600)*1000).toISOString(), exitCode:0, elapsedSeconds:6, tokens:null, status:'ok', note:'', reason:'success', nextEpoch: now+1*60 }
          ]},
        codex:{ status:'ok', exitCode:0, variant:'gpt-5.4, low effort', note:'', nextEpoch: now + 52*60,
          windowSeconds:18060, tokens:11298, elapsedSeconds:11, lastSuccessAt:new Date((now-2*60)*1000).toISOString(),
          stats:{count:6, ok:4, warn:2, err:0, failStreak:0, totalTokens:45200, avgTokens:11300, lastSuccessAt:new Date((now-2*60)*1000).toISOString()},
          sessions:[
            { at:new Date((now-2*60)*1000).toISOString(), exitCode:0, elapsedSeconds:11, tokens:11298, status:'ok', note:'', reason:'success', nextEpoch: now+52*60 },
            { at:new Date((now-5*3600)*1000).toISOString(), exitCode:0, elapsedSeconds:14, tokens:11288, status:'ok', note:'', reason:'success', nextEpoch: now-2*60 },
            { at:new Date((now-6*3600)*1000).toISOString(), exitCode:1, elapsedSeconds:40, tokens:null, status:'warn', note:'websocket 重连失败', reason:'retry', nextEpoch: now-5*3600 },
            { at:new Date((now-10*3600)*1000).toISOString(), exitCode:0, elapsedSeconds:118, tokens:11393, status:'ok', note:'', reason:'success', nextEpoch: now-6*3600 }
          ]}
      }}
  };
}

/* ---------- API ---------- */
async function getJSON(url){
  const r = await fetch(url, { headers:{accept:'application/json'} });
  if (!r.ok) throw new Error(url+' '+r.status);
  return r.json();
}

async function load(){
  try{
    const [sys, t, p, r, k] = await Promise.all([
      getJSON('/api/system'), getJSON('/api/tasks'), getJSON('/api/projects'), getJSON('/api/runs'), getJSON('/api/keepalive')
    ]);
    system = sys; tasks = t.tasks || []; projects = p.projects || []; runs = r.runs || []; keepalive = k || keepalive;
    MODE = 'live'; loadError = null; lastLoadedAt = new Date();
  }catch(e){
    const d = demoData();
    system = d.system; tasks = d.tasks; projects = d.projects; runs = d.runs; keepalive = d.keepalive;
    MODE = 'demo'; loadError = e; lastLoadedAt = new Date();
  }
  renderAll();
}

/* ---------- Status mapping ---------- */
function taskStatus(t){
  if (t.running) return {status:'run',label:'运行中'};
  if (!t.enabled) return {status:'idle',label:'已停用'};
  const m = { success:{status:'ok',label:'上次成功'}, failed:{status:'err',label:'上次失败'},
              auth_failed:{status:'warn',label:'登录失败'}, never:{status:'pending',label:'待运行'} };
  return m[t.lastStatus] || {status:'pending',label:'待运行'};
}
/* ---------- Task lifecycle phases ---------- */
// Lifecycle axis (orthogonal to last-result status): where a task sits in its
// run cycle. Active phases float to the top of the list; archive phases drop
// into a collapsible group so finished/expired tasks stop crowding live ones.
const PHASE = {
  run:      {rank:0, group:'active',  dot:'run',     label:'运行中'},
  upcoming: {rank:1, group:'active',  dot:'pending', label:'待运行'},
  done:     {rank:2, group:'archive', dot:'ok',      label:'已完成'},
  expired:  {rank:3, group:'archive', dot:'warn',    label:'已过期'},
  disabled: {rank:4, group:'archive', dot:'idle',    label:'已停用'},
};
function taskPhase(t){
  if (t.running) return 'run';
  if (!t.enabled) return 'disabled';
  const nextMs = t.nextRunAt ? new Date(t.nextRunAt).getTime() : 0;
  if (nextMs > Date.now()) return 'upcoming';          // recurring or once not yet fired
  if (!t.schedule || t.schedule.type==='manual') return 'upcoming'; // manual tasks stay ready
  if (t.lastRunAt) return 'done';                      // fired, nothing scheduled next
  return 'expired';                                    // scheduled time passed, never ran
}
function taskSortTie(t, phase){
  // ascending sort within a phase
  if (phase==='upcoming') return t.nextRunAt ? new Date(t.nextRunAt).getTime() : Infinity; // soonest first
  if (phase==='done')    return -(t.lastRunAt ? new Date(t.lastRunAt).getTime() : 0);       // most recent first
  if (phase==='expired') return -(t.schedule?.runAt ? new Date(t.schedule.runAt).getTime() : 0);
  return 0;
}
function sortedTasks(){
  return [...tasks].sort((a,b)=>{
    const pa=taskPhase(a), pb=taskPhase(b);
    if (PHASE[pa].rank!==PHASE[pb].rank) return PHASE[pa].rank-PHASE[pb].rank;
    const ta=taskSortTie(a,pa), tb=taskSortTie(b,pb);
    if (ta!==tb) return ta-tb;
    return String(a.name||'').localeCompare(String(b.name||''),'zh');
  });
}

function scheduleText(s){
  if (!s || s.type==='manual') return '仅手动';
  if (s.type==='once') return '一次性 · '+(s.runAt? new Date(s.runAt).toLocaleString('zh-CN'):'未设定');
  if (s.type==='daily') return '每天 '+((s.times||[]).join(', ')||'未设定');
  if (s.type==='weekly') return '每周 '+((s.days||[]).join('/'))+' · '+((s.times||[]).join(', '));
  if (s.type==='interval') return '每 '+(s.minutes||'?')+' 分钟';
  return s.type;
}

/* ---------- Countdown ---------- */
function countdownText(epochSec){
  let diff = Math.round(epochSec - Date.now()/1000);
  if (diff<=0) return {txt:'已到期',cls:'over'};
  const h=Math.floor(diff/3600), m=Math.floor((diff%3600)/60), s=diff%60;
  const cls = diff<1800?'soon':'';
  if (h>0) return {txt:`${h}h ${String(m).padStart(2,'0')}m`,cls};
  return {txt:`${m}m ${String(s).padStart(2,'0')}s`,cls};
}
function cdSpan(epochSec){
  const c = countdownText(epochSec);
  return `<span class="v countdown ${c.cls}" data-cd="${epochSec}">${c.txt}</span>`;
}

/* ---------- Card markup ---------- */
function metaRows(rows){
  return rows.filter(Boolean).map(([k,v])=>`<div class="mrow"><span class="k">${k}</span>${v}</div>`).join('');
}
function valText(v, code){ return `<span class="v${code?' code':''}">${esc(v)}</span>`; }

function cardShell({id, status, glyph, title, sub, badge, sw, meta, detail, busy}){
  const st = STATUS[status] || STATUS.idle;
  const gInner = glyph.mono ? esc(glyph.mono) : iconSvg(glyph.icon);
  return `<article class="card${busy?' busy':''}" data-id="${id}" data-status="${status}">
    <div class="card-main" data-toggle>
      <div class="row1">
        <div class="glyph${glyph.mono?' mono':''}" style="background:${glyph.bg}">${gInner}</div>
        <div class="titlewrap">
          <div class="t">${esc(title)}</div>
          ${sub?`<div class="s">${esc(sub)}</div>`:''}
        </div>
        <span class="badge ${st.cls}"><span class="dot ${st.cls}"></span>${esc(badge||st.label)}</span>
        ${sw||''}
      </div>
      ${meta?`<div class="meta">${meta}</div>`:''}
    </div>
    ${detail?`<div class="detail"><div class="detail-in">${detail}</div></div>`:''}
  </article>`;
}
function detailBlock({desc, kv, note, extra, code, codeLabel, codeDark, actions}){
  const kvHtml = kv && kv.length ? `<div><div class="dlabel">详情</div><dl class="kv">${kv.filter(Boolean).map(([k,v])=>`<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl></div>` : '';
  const noteHtml = note ? `<div class="mrow" style="color:var(--orange-900);align-items:flex-start">${iconSvg('bell')}<span class="v" style="white-space:normal">${esc(note)}</span></div>` : '';
  const codeHtml = code ? `<div><div class="dlabel">${esc(codeLabel||'命令')}</div><div class="codeblock${codeDark?' dark':''}">${esc(code)}</div></div>` : '';
  const actHtml = actions && actions.length ? `<div class="dactions">${actions.map(a=>`<button class="mini ${a.danger?'danger':''}" data-act="${a.act}" data-arg="${esc(a.arg||'')}">${iconSvg(a.icon)}${esc(a.label)}</button>`).join('')}</div>` : '';
  return `${desc?`<p style="margin:0;font-size:12.5px;color:var(--body);line-height:1.55">${esc(desc)}</p>`:''}${kvHtml}${noteHtml}${extra||''}${codeHtml}${actHtml}`;
}

/* ---------- keepalive session helpers ---------- */
const KA_REASON = {success:'5h1m', retry:'重试', reset:'限额重置'};
function fmtTokens(n){ return n==null ? '' : (n>=1000 ? (n/1000).toFixed(1).replace(/\.0$/,'')+'k' : String(n)); }
function fmtShortTime(iso){
  if(!iso) return '—';
  const d = new Date(iso);
  return d.toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false});
}
// Compact "usage" string for a service: latest probe tokens + window aggregate.
function kaUsageText(svc){
  const s = svc?.stats || {};
  const last = svc?.tokens!=null ? fmtTokens(svc.tokens)+' tok' : null;
  const agg = s.avgTokens!=null ? `均 ${fmtTokens(s.avgTokens)}` : null;
  return [last, agg].filter(Boolean).join(' · ') || (svc?.elapsedSeconds!=null?`${svc.elapsedSeconds}s 探活`:'—');
}
// Timeline of recent keepalive sessions: time point · usage/elapsed · window outcome.
function kaSessions(svc){
  const ss = (svc?.sessions||[]).slice(0,8);
  if(!ss.length) return '';
  const rows = ss.map(s=>{
    const st = STATUS[s.status]||STATUS.idle;
    const bits = [
      s.elapsedSeconds!=null ? `${s.elapsedSeconds}s` : '',
      s.tokens!=null ? fmtTokens(s.tokens)+' tok' : '',
      s.note || ''
    ].filter(Boolean).join(' · ') || `exit=${s.exitCode}`;
    return `<div class="katl-row" data-st="${s.status}">
      <span class="dot ${st.cls}"></span>
      <span class="katl-t">${esc(fmtShortTime(s.at))}</span>
      <span class="katl-d">${esc(bits)}</span>
      <span class="katl-r">${esc(KA_REASON[s.reason]||'')}</span>
    </div>`;
  }).join('');
  return `<div><div class="dlabel">最近会话 · 时间点与用量</div><div class="katl">${rows}</div></div>`;
}

/* ----- infra (stable infrastructure) builders ----- */
// Returns config objects usable both as compact pills and (in status view) as full cards.
function infraItems(){
  const ka = keepalive.services || {};
  const kaWorst = ['err','warn','limit','ok'].find(s => ka.claude?.status===s || ka.codex?.status===s) || 'idle';
  const runnerUp = MODE==='live';
  const kaItem = (name, label, sub, svc, bg) => {
    const status = svc?.status || 'idle';
    const stats = svc?.stats || {};
    const act = (system?.engines||{})[name] || {};
    const actText = act.activeProjects
      ? `${act.activeProjects} 个项目${act.lastActiveAt?` · 最近 ${relTime(act.lastActiveAt)}`:''}`
      : '暂无活跃项目';
    const badgeMap = {ok:'正常',limit:'额度待重置',warn:'间歇',err:'受阻',idle:'无数据'};
    const failStreak = stats.failStreak || 0;
    const anomaly = failStreak>0
      ? `连续 ${failStreak} 次未成功${svc?.note?`：${svc.note}`:''}`
      : (stats.err>0||stats.warn>0) ? `近 ${stats.count} 次：${stats.err} 受阻 · ${stats.warn} 间歇` : '';
    return {
      id:'ka-'+name, status,
      glyph:{mono: name==='claude'?'CC':'cx', bg},
      title:label, sub,
      badge: svc?.note ? (svc.note.length>10?badgeMap[status]:svc.note) : badgeMap[status],
      statText: svc?.nextEpoch ? '' : (svc?.exitCode!=null?`exit=${svc.exitCode}`:''),
      meta: metaRows([
        ['5h 窗口', svc?.nextEpoch ? cdSpan(svc.nextEpoch) : valText('—')],
        ['用量', valText(kaUsageText(svc))],
        ['会话', valText(`${stats.ok||0}/${stats.count||0} 正常${failStreak?` · 连失 ${failStreak}`:''}`)],
        ['项目活跃', valText(actText)]
      ]),
      detail: detailBlock({
        desc: name==='claude'
          ? '普通终端 claude -p 可成功，但 launchd/背景执行可能返回 403。state 文件与 Codex 独立。'
          : 'launchd 下整体可成功；偶发 websocket 重连失败时 30 分钟后重试。',
        kv:[
          ['本次窗口起', fmtShortTime(svc?.lastSuccessAt)],
          ['窗口重置', svc?.nextEpoch ? new Date(svc.nextEpoch*1000).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}) : '—'],
          ['窗口长度', svc?.windowSeconds?`${svc.windowSeconds}s (5h1m)`:'18060s (5h1m)'],
          ['上次结果', svc?.exitCode!=null?`exit=${svc.exitCode}`+(svc.elapsedSeconds!=null?` · ${svc.elapsedSeconds}s`:''):'—'],
          ['最近用量', svc?.tokens!=null?`${svc.tokens.toLocaleString('en-US')} tokens`:'未上报'],
          stats.avgTokens!=null?['平均用量', `${stats.avgTokens.toLocaleString('en-US')} tokens / 次`]:null,
          ['会话统计', `${stats.count||0} 次 · ${stats.ok||0} 正常 · ${stats.warn||0} 间歇 · ${stats.err||0} 受阻`],
          ['活跃项目', actText],
          ['本地任务', `${act.taskCount||0} 个`],
          svc?.note?['说明', svc.note]:null,
          ['退避', status==='ok'?'5h1m':status==='limit'?'待额度重置':'30 分钟重试']
        ],
        note: anomaly || null,
        extra: kaSessions(svc),
        code: name==='claude'?'claude setup-token':'launchctl print gui/$(id -u)/com.kolar.keepalive-cc-codex',
        codeLabel: name==='claude'?'修复建议':'查看状态',
        actions:[
          {act:'kalog',icon:'download',label:'查看日志'},
          name==='claude'?{act:'copy',arg:'claude setup-token',icon:'copy',label:'复制修复命令'}:null
        ].filter(Boolean)
      })
    };
  };
  return [
    {
      id:'tool-runner', status: runnerUp?'run':'warn',
      glyph:{icon:'send', bg:'linear-gradient(135deg,#1473e6,#0d66d0)'},
      title:'Claude Task Runner', sub:`localhost:${system?.port||4321} · LaunchAgent`,
      badge: runnerUp?'运行中':'离线',
      statText: `${system?.runningCount??tasks.filter(t=>t.running).length} 运行 · ${system?.taskCount??tasks.length} 任务`,
      meta: metaRows([
        ['类型', valText('Web 配置 + 调度')],
        ['任务', valText(`${system?.taskCount??tasks.length} 个 · ${system?.enabledCount??tasks.filter(t=>t.enabled).length} 启用`)],
        ['运行中', valText(`${system?.runningCount??tasks.filter(t=>t.running).length} 个任务`)]
      ]),
      detail: detailBlock({
        desc:'人离开电脑时按配置触发 Claude Code 或其他编程命令。常驻为当前用户的 macOS LaunchAgent，睡眠期间不跑，唤醒后补跑到期日程。',
        kv:[['端口', system?.port||4321],['常驻','com.kolar LaunchAgent'],['配置','data/projects.json · tasks.json'],['日志','logs/'],['触发','手动 / 一次性 / 每日 / 每周 / 间隔']],
        code:'claude --print "$TASK_PROMPT" --permission-mode auto', codeLabel:'默认命令模板',
        actions:[{act:'copy',arg:'npm start',icon:'copy',label:'复制启动命令'},{act:'copy',arg:'npm run install-daemon',icon:'copy',label:'复制常驻命令'}]
      })
    },
    {
      id:'tool-keepalive', status: kaWorst,
      glyph:{icon:'bell', bg:'linear-gradient(135deg,#da7b11,#bd5b00)'},
      title:'keepalive-cc-codex', sub:'LaunchAgent · 保活进程',
      badge: kaWorst==='err'?'需关注':(kaWorst==='warn'?'间歇':kaWorst==='limit'?'额度待重置':'运行中'),
      statText:'用量窗口保活',
      meta: metaRows([
        ['Claude 窗口', ka.claude?.nextEpoch ? cdSpan(ka.claude.nextEpoch) : valText('—')],
        ['Codex 窗口', ka.codex?.nextEpoch ? cdSpan(ka.codex.nextEpoch) : valText('—')],
        ['会话', valText(`CC ${ka.claude?.stats?.ok||0}/${ka.claude?.stats?.count||0} · cx ${ka.codex?.stats?.ok||0}/${ka.codex?.stats?.count||0} 正常`)]
      ]),
      detail: detailBlock({
        desc:'长驻 launchd 后台进程，独立检查 Claude 与 Codex，再睡到下一个到期服务。成功 ping 等 5h1m；瞬时失败 30 分钟后重试。',
        kv:[
          ['脚本','~/.local/bin/keepalive-cc-codex.sh'],
          ['日志', keepalive.logFile||'~/.local/var/log/keepalive-cc-codex.log'],
          ['成功间隔','18060s (5h1m)'],['重试','30 分钟'],
          ['Claude 重置', ka.claude?.nextEpoch ? new Date(ka.claude.nextEpoch*1000).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}) : '—'],
          ['Codex 重置', ka.codex?.nextEpoch ? new Date(ka.codex.nextEpoch*1000).toLocaleString('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false}) : '—']
        ],
        note: [
          (ka.claude?.stats?.failStreak>0)?`Claude 连续 ${ka.claude.stats.failStreak} 次未成功`:'',
          (ka.codex?.stats?.failStreak>0)?`Codex 连续 ${ka.codex.stats.failStreak} 次未成功`:''
        ].filter(Boolean).join('；') || null,
        code:'launchctl bootout gui/$(id -u) ~/Library/LaunchAgents/com.kolar.keepalive-cc-codex.plist 2>/dev/null || true\nlaunchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.kolar.keepalive-cc-codex.plist',
        codeLabel:'重载 LaunchAgent', codeDark:true,
        actions:[{act:'kalog',icon:'download',label:'查看保活日志'},{act:'copy',arg:'launchctl bootout gui/$(id -u) ~/Library/LaunchAgents/com.kolar.keepalive-cc-codex.plist 2>/dev/null || true\nlaunchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.kolar.keepalive-cc-codex.plist',icon:'copy',label:'复制重载命令'}]
      })
    },
    kaItem('claude','Claude','claude (haiku) · launchd', ka.claude, 'linear-gradient(135deg,#d7373f,#c9252d)'),
    kaItem('codex','Codex','codex (gpt-5.4, low) · launchd', ka.codex, 'linear-gradient(135deg,#2d9d78,#12805c)')
  ];
}

/* compact pill for the infra strip */
function infraPill(it){
  const st = STATUS[it.status] || STATUS.idle;
  const g = it.glyph.mono
    ? `<span class="pg mono" style="background:${it.glyph.bg}">${esc(it.glyph.mono)}</span>`
    : `<span class="pg" style="background:${it.glyph.bg}">${iconSvg(it.glyph.icon)}</span>`;
  return `<button class="pill" data-infra="${it.id}" aria-expanded="false">
    ${g}
    <span class="pmeta">
      <span class="pname">${esc(it.title)}</span>
      <span class="pstat"><span class="dot ${st.cls}"></span>${esc(it.badge||st.label)}${it.statText?` · ${esc(it.statText)}`:''}</span>
    </span>
  </button>`;
}

function taskCard(t){
  const ts = taskStatus(t);
  const bg = ts.status==='idle' ? 'linear-gradient(135deg,#9f9f9f,#818181)'
           : ts.status==='err' ? 'linear-gradient(135deg,#d7373f,#c9252d)'
           : ts.status==='pending' ? 'linear-gradient(135deg,#6767ec,#4b4bd6)'
           : 'linear-gradient(135deg,#2680eb,#1473e6)';
  const sw = `<button class="switch" role="switch" aria-checked="${!!t.enabled}" title="启用/停用" data-switch></button>`;
  const last = t.lastRunAt ? new Date(t.lastRunAt).toLocaleString('zh-CN') : '从未运行';
  return cardShell({
    id:t.id, status:ts.status, busy:t.running,
    glyph:{icon:'send', bg},
    title:t.name, sub: homeTilde(t.resolvedCwd||t.cwd),
    badge:ts.label, sw,
    meta: metaRows([
      ['项目', valText(t.projectName||'未绑定')],
      ['触发', valText(scheduleText(t.schedule))],
      t.nextRunAt ? ['下次', cdSpan(Math.floor(new Date(t.nextRunAt).getTime()/1000))] : ['上次', valText(`${t.lastStatus||'never'} · ${last}`)]
    ]),
    detail: detailBlock({
      kv:[
        ['执行器', execLabel(t.executor)],
        ['命令模板', t.commandTemplate],
        ['运行路径', t.resolvedCwd||t.cwd],
        t.projectName?null:['备用路径', t.cwd],
        (t.images&&t.images.length)?['图片附件', t.images.length+' 张']:null,
        ['登录检查', t.authCheckEnabled? (t.authCheckCommand||'claude auth status') : '关闭'],
        ['最长运行', (t.maxRuntimeMinutes||90)+' 分钟'],
        ['上次运行', last],
        ['上次结果', t.lastStatus||'never']
      ],
      code: t.prompt, codeLabel:'任务 Prompt',
      actions:[
        {act:'run',icon:'play',label:'立即运行'},
        {act:'edit',icon:'edit',label:'编辑'},
        {act:'clone',icon:'add',label:'复制为新任务'},
        t.lastLog?{act:'log',arg:t.lastLog,icon:'download',label:'查看日志'}:null,
        {act:'del-task',icon:'trash',label:'删除',danger:true}
      ].filter(Boolean)
    })
  });
}

// Runs that belong to this project — matched by resolved cwd (logs record it),
// newest first. cwd is the robust link (task names can change / collapse in filenames).
function runsForProject(p){
  return runs
    .filter(r => r.cwd && (r.cwd===p.path || homeTilde(r.cwd)===homeTilde(p.path)))
    .sort((a,b)=> String(b.startedAt).localeCompare(String(a.startedAt)));
}
function runTime(iso){
  if (!iso) return '—';
  const d = new Date(iso); if (isNaN(d)) return '—';
  const p = n=>String(n).padStart(2,'0');
  return `${p(d.getMonth()+1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
function runRow(r){
  const rs = RUN_STATUS[r.status] || RUN_STATUS.unknown;
  return `<div class="run">
    <span class="rtime">${runTime(r.startedAt)}</span>
    <span class="rname">${esc(r.taskName||'—')}</span>
    <span class="rbadge ${rs.cls}">${esc(rs.label)}</span>
    ${r.file?`<button class="rlog" data-act="log" data-arg="${esc(r.file)}">日志</button>`:''}
  </div>`;
}

// Compact "who/when/how much" line for the latest editor session on a project:
// engine chip · relative recency · session count.
function sessionLine(p){
  const eng = ENGINE_META[p.lastEngine] || (p.engines&&p.engines[0]&&ENGINE_META[p.engines[0].engine]) || null;
  const parts = [];
  if (eng) parts.push(`<span class="echip ${eng.cls}">${esc(eng.mono)}</span>`);
  if (p.lastActiveAt) parts.push(`<span class="sess-m">${esc(relTime(p.lastActiveAt))}</span>`);
  if (p.sessionCount) parts.push(`<span class="sess-m">${p.sessionCount} 次会话</span>`);
  if (!parts.length) return null;
  return `<span class="v sess-line">${parts.join('<span class="sess-dot">·</span>')}</span>`;
}

function projectCard(p){
  const linked = tasks.filter(t=>t.projectId===p.id).map(t=>t.name);
  const pruns = runsForProject(p);
  const latest = pruns[0];
  const palette = ['#3c3c3c,#222','#2d9d78,#12805c','#6767ec,#4b4bd6','#d83790,#c038cc','#2680eb,#0d66d0','#da7b11,#bd5b00'];
  const bg = 'linear-gradient(135deg,'+palette[(p.name||'').length % palette.length]+')';
  const latestStatus = latest ? (RUN_STATUS[latest.status]||RUN_STATUS.unknown) : null;
  const runsHtml = pruns.length
    ? `<div class="runs">${pruns.map(runRow).join('')}</div>`
    : `<div class="empty" style="padding:12px">该项目暂无运行记录</div>`;
  const actions = [
    {act:'use-project',icon:'add',label:'用于新任务'},
    {act:'edit-project',icon:'edit',label:'编辑'},
    {act:'pin-project',icon:'pin',label:p.pinned?'取消常用':'固定常用'},
    {act:'del-project',icon:'trash',label:'删除',danger:true}
  ];
  // Lead with what the project was about (session title) instead of its path.
  const sub = p.sessionLabel || homeTilde(p.path);
  const sess = sessionLine(p);
  const runVal = pruns.length
    ? `<span class="v"><span class="dot ${latestStatus.cls}" style="display:inline-block;margin-right:6px;vertical-align:-1px"></span>${pruns.length} 次 · 最近 ${esc(runTime(latest.startedAt))} ${esc(latestStatus.label)}</span>`
    : null;
  const detail = `
    ${p.lastSessionPrompt?`<div><div class="dlabel">最近会话 Prompt</div><p style="margin:0;font-size:12.5px;color:var(--body);line-height:1.55">${esc(p.lastSessionPrompt)}</p></div>`:''}
    <div><div class="dlabel">详情</div><dl class="kv">
      <dt>路径</dt><dd>${esc(homeTilde(p.path))}</dd>
      ${p.lastSessionBranch?`<dt>分支</dt><dd>${esc(p.lastSessionBranch)}</dd>`:''}
      ${p.sessionCount?`<dt>会话数</dt><dd>${p.sessionCount}</dd>`:''}
      ${(p.engines&&p.engines.length)?`<dt>引擎</dt><dd>${p.engines.map(e=>`${esc((ENGINE_META[e.engine]||{}).label||e.engine)} ${esc(relTime(e.at))}`).join('，')}</dd>`:''}
    </dl></div>
    ${linked.length?`<div><div class="dlabel">关联任务</div><p style="margin:0;font-size:12.5px;color:var(--body)">${esc(linked.join('、'))}</p></div>`:''}
    <div><div class="dlabel">运行历史 · 时间倒序 (${pruns.length})</div>${runsHtml}</div>
    <div class="dactions">${actions.map(a=>`<button class="mini ${a.danger?'danger':''}" data-act="${a.act}" data-arg="${esc(a.arg||'')}">${iconSvg(a.icon)}${esc(a.label)}</button>`).join('')}</div>`;
  return cardShell({
    id:p.id, status:'ok',
    glyph:{icon: p.path==='/Users/kolar'?'home':'folder', bg},
    title:p.name, sub,
    badge: p.pinned?'常用':'项目',
    meta: metaRows([
      sess ? ['活跃', sess] : null,
      runVal ? ['运行', runVal] : (linked.length?['关联', valText(linked.join('、'))]:null),
      p.lastSessionBranch ? ['分支', valText(p.lastSessionBranch, true)] : null
    ].filter(Boolean)),
    detail
  });
}

/* ---------- Board render ---------- */
// settings icon path (board head) reuse refresh-ish; map to existing
ICONS.settings = ICONS.refresh;

function cardStatusOf(html){ const m = html.match(/data-status="([^"]+)"/); return m?m[1]:'idle'; }

// Apply the active status filter as a visual dim on a rendered card string.
function applyDim(h){
  if (filter==='all' || cardStatusOf(h)===filter) return h;
  return h.replace('class="card', 'class="card dim');
}

// Render a phase-ordered list of tasks with a small lifecycle divider before
// each new phase, so the run cycle reads top-to-bottom inside the group.
function taskGroupHtml(list){
  let html='', lastPhase=null;
  for (const t of list){
    const ph = taskPhase(t);
    if (ph!==lastPhase){
      const p = PHASE[ph];
      const n = list.filter(x=>taskPhase(x)===ph).length;
      html += `<div class="phase-label"><span class="dot ${p.dot}"></span>${p.label}<span class="phase-n">${n}</span></div>`;
      lastPhase = ph;
    }
    html += applyDim(taskCard(t));
  }
  return html;
}

// The 定时任务 column: active/upcoming tasks up top, finished/expired/disabled
// folded into a collapsible archive group whose open state survives re-renders.
function tasksColumn(){
  const sorted  = sortedTasks();
  const active  = sorted.filter(t=>PHASE[taskPhase(t)].group==='active');
  const archive = sorted.filter(t=>PHASE[taskPhase(t)].group==='archive');
  const activeHtml = active.length
    ? taskGroupHtml(active)
    : `<div class="empty">暂无进行中或待运行的任务</div>`;
  const archiveHtml = archive.length
    ? `<details class="lifecycle-group" data-archive${archiveOpen?' open':''}>
        <summary>已完成 · 已过期 · 停用<span class="lg-count">${archive.length}</span></summary>
        <div class="lg-body">${taskGroupHtml(archive)}</div>
      </details>`
    : '';
  return `<section class="col tasks">
    <div class="col-head">
      <div class="ci" style="background:#1473e6">${iconSvg('send')}</div>
      <h2>定时任务</h2>
      <span class="count">${tasks.length}</span>
      <button class="col-add" data-add="tasks">${iconSvg('add')}新建</button>
    </div>
    <div class="col-body">${activeHtml}${archiveHtml}</div>
  </section>`;
}

// The 本地项目 column: pinned ("常用") projects shown as cards, the long tail
// folded into a collapsible group so the panel stays focused on what you use.
function projectsColumn(){
  const pinned = projects.filter(p=>p.pinned);
  const rest   = projects.filter(p=>!p.pinned);
  const grid = (list)=>list.map(p=>applyDim(projectCard(p))).join('');
  const pinnedHtml = pinned.length
    ? `<div class="proj-grid">${grid(pinned)}</div>`
    : `<div class="empty">还没有常用项目 · 在任意项目卡片里点「固定常用」</div>`;
  const restHtml = rest.length
    ? `<details class="lifecycle-group" data-archive-proj${projectsOpen?' open':''}>
        <summary>其他项目<span class="lg-count">${rest.length}</span></summary>
        <div class="lg-body proj-grid">${grid(rest)}</div>
      </details>`
    : '';
  return `<section class="col projects">
    <div class="col-head">
      <div class="ci" style="background:#12805c">${iconSvg('folder')}</div>
      <h2>本地项目</h2>
      <span class="count">${projects.length}</span>
      <button class="col-add" data-add="projects">${iconSvg('add')}新建</button>
    </div>
    <div class="col-body">${pinnedHtml}${restHtml}</div>
  </section>`;
}

// One column section, with status-based dimming applied.
function colSection(col){
  const cards = col.cards.map(applyDim).join('');
  const add = col.add ? `<button class="add-card" data-add="${col.add}">${iconSvg('add')}${col.addLabel}</button>` : '';
  return `<section class="col${col.cls?' '+col.cls:''}">
    <div class="col-head">
      <div class="ci" style="background:${col.color}">${iconSvg(col.icon)}</div>
      <h2>${col.name}</h2>
      <span class="count">${col.cards.length}</span>
    </div>
    <div class="col-body">
      ${cards || `<div class="empty">暂无${col.name}</div>`}
      ${add}
    </div>
  </section>`;
}

let infraCache = [];
let openInfraId = null;

function renderInfra(){
  infraCache = infraItems();
  $('infra').innerHTML =
    `<div class="infra-rail">${infraCache.map(infraPill).join('')}</div>` +
    `<div class="infra-detail" id="infraDetail" hidden></div>`;
}
function openInfra(id){
  const panel = $('infraDetail'); if (!panel) return;
  const it = infraCache.find(x=>x.id===id);
  document.querySelectorAll('.pill').forEach(x=>x.setAttribute('aria-expanded', String(x.dataset.infra===id && !!it)));
  if (!it){ panel.hidden=true; panel.innerHTML=''; openInfraId=null; return; }
  const st = STATUS[it.status] || STATUS.idle;
  panel.innerHTML = `<div class="di-head">
      <span class="badge ${st.cls}"><span class="dot ${st.cls}"></span>${esc(it.badge||st.label)}</span>
      <strong class="di-title">${esc(it.title)}</strong>
      <span class="di-sub">${esc(it.sub||'')}</span>
    </div><div class="detail-in">${it.detail}</div>`;
  panel.hidden=false; openInfraId=id; bindActionButtons(panel);
}
function bindInfra(){
  document.querySelectorAll('.pill').forEach(p=>p.addEventListener('click', ()=>{
    const id = p.dataset.infra;
    openInfra(openInfraId===id ? null : id);
  }));
  if (openInfraId) openInfra(openInfraId);  // keep panel open across refreshes
}

function renderBoard(){
  const board = $('board');
  if (view==='category'){
    $('infra').hidden = false;
    renderInfra();
    board.classList.add('two');
    board.innerHTML = tasksColumn() + projectsColumn();
  } else {
    $('infra').hidden = true; $('infra').innerHTML=''; openInfraId=null;
    board.classList.remove('two');
    const order=[['run','运行中','#2680eb','send'],['pending','待运行','#6767ec','send'],['err','异常','#c9252d','bell'],['warn','需关注','#da7b11','bell'],['ok','正常','#12805c','folder'],['idle','已停用','#9f9f9f','settings']];
    const all = [...infraItems().map(cardShell), ...sortedTasks().map(taskCard), ...projects.map(projectCard)];
    const cols = order
      .map(([sid,name,color,icon])=>({id:sid,name,color,icon,cards: all.filter(h=>cardStatusOf(h)===sid)}))
      .filter(c=>c.cards.length);
    board.innerHTML = cols.map(colSection).join('');
  }
  bindCards();
  if (view==='category') bindInfra();
}

function renderStats(){
  const all = [...tasks.map(t=>taskStatus(t).status)];
  if (keepalive.services){ ['claude','codex'].forEach(s=>{ if(keepalive.services[s]) all.push(keepalive.services[s].status); }); }
  const n = (s)=>all.filter(x=>x===s).length;
  const items=[
    ['run','run', tasks.filter(t=>t.running).length, ' 运行'],
    ['err','err', n('err'), ' 异常'],
    ['warn','warn', n('warn'), ' 关注'],
    ['idle','idle', projects.length, ' 项目']
  ];
  $('stats').innerHTML = items.map(([k,dot,num,lab])=>`<span class="stat"><span class="dot ${dot}"></span><b>${num}</b>${lab}</span>`).join('');
  const mode = $('mode');
  mode.className = 'mode '+(MODE==='live'?'live':'demo');
  mode.innerHTML = `<span class="dot ${MODE==='live'?'ok':'warn'}"></span>${MODE==='live'?'实时':'演示数据'}`;
}

function newestDataTime(){
  const values = [];
  for (const t of tasks) values.push(t.updatedAt, t.lastRunAt, t.nextRunAt);
  for (const p of projects) values.push(p.updatedAt, p.createdAt);
  for (const r of runs) values.push(r.startedAt, r.finishedAt);
  for (const svc of Object.values(keepalive?.services || {})) {
    values.push(svc.lastSuccessAt);
    for (const s of svc.sessions || []) values.push(s.at);
  }
  return values
    .map(v => v ? new Date(v) : null)
    .filter(d => d && !Number.isNaN(d.getTime()))
    .sort((a,b)=>b-a)[0] || null;
}
function renderNotice(){
  const notice = $('notice');
  if (!notice) return;
  let msg = '';
  if (MODE === 'demo') {
    msg = `后端接口不可用，当前显示的是内置演示快照，不是最新数据。${loadError?.message ? `错误：${loadError.message}` : ''}`;
  } else {
    const newest = newestDataTime();
    if (newest) {
      const ageMs = Date.now() - newest.getTime();
      if (ageMs > 24 * 60 * 60 * 1000) {
        msg = `后端已连接，但业务数据最近更新时间是 ${newest.toLocaleString('zh-CN')}。点击“同步”可从 Claude 本地项目历史刷新项目列表。`;
      }
    }
  }
  if (!msg) {
    notice.hidden = true;
    notice.innerHTML = '';
    return;
  }
  notice.hidden = false;
  notice.innerHTML = `<div class="notice-in">${iconSvg('bell')}<span>${esc(msg)}</span></div>`;
}

function renderFilters(){
  const opts=[['all','全部','idle'],['run','运行中','run'],['err','异常','err'],['warn','需关注','warn'],['idle','已停用','idle']];
  $('filters').innerHTML = opts.map(([id,lab,dot])=>`<button class="chip" data-filter="${id}" aria-pressed="${filter===id}">${id!=='all'?`<span class="dot ${dot}"></span>`:''}${lab}</button>`).join('');
}
function renderAll(){ renderStats(); renderFilters(); renderNotice(); renderBoard(); }

/* ---------- Toast ---------- */
function toast(msg, kind=''){
  const el = document.createElement('div');
  el.className = 'toast '+(kind||'');
  el.innerHTML = (kind==='err'?'':`<span class="dot ok"></span>`)+esc(msg);
  $('toasts').appendChild(el);
  setTimeout(()=>{ el.style.opacity='0'; el.style.transition='opacity .3s'; setTimeout(()=>el.remove(),300); }, 2200);
}
async function copyText(text){
  try{ await navigator.clipboard.writeText(text); toast('已复制到剪贴板'); }
  catch{ toast('复制失败，请手动选择', 'err'); }
}

/* ---------- Card interactions ---------- */
// Bind [data-act] buttons within a scope; idempotent so the infra panel (rendered
// after the board) can be bound separately without double-firing board buttons.
function bindActionButtons(scope=document){
  scope.querySelectorAll('[data-act]').forEach(b=>{
    if (b._actBound) return;
    b._actBound = true;
    b.addEventListener('click', e=>{
      e.stopPropagation();
      // id comes from the nearest [data-id] host — a card on the board, or the
      // popup body when actions are triggered from the detail popup.
      const host = b.closest('[data-id]'); const id = host?.dataset.id;
      handleAction(b.dataset.act, id, b.dataset.arg, b);
    });
  });
}
const openCards = new Set();   // card ids kept expanded across auto-refresh re-renders
let archiveOpen = false;       // task archive group open state, persisted across re-renders
let projectsOpen = false;      // "其他项目" group open state, persisted across re-renders

function bindCards(){
  const arch = document.querySelector('details[data-archive]');
  if (arch) arch.addEventListener('toggle', ()=>{ archiveOpen = arch.open; });
  const archProj = document.querySelector('details[data-archive-proj]');
  if (archProj) archProj.addEventListener('toggle', ()=>{ projectsOpen = archProj.open; });
  document.querySelectorAll('[data-toggle]').forEach(el=>el.addEventListener('click', e=>{
    if (e.target.closest('[data-switch]') || e.target.closest('[data-act]')) return;
    const card = el.closest('.card');
    // archived (已完成 等) cards live in a compact grid where inline accordion is
    // awkward — show their detail in a popup instead.
    if (card.closest('[data-archive]')) { openCardPopup(card); return; }
    const open = card.classList.toggle('open');
    if (open) openCards.add(card.dataset.id); else openCards.delete(card.dataset.id);
  }));
  // re-apply persisted open state after each render so refreshes don't collapse cards
  document.querySelectorAll('.card[data-id]').forEach(card=>{
    if (openCards.has(card.dataset.id)) card.classList.add('open');
  });
  document.querySelectorAll('[data-switch]').forEach(sw=>sw.addEventListener('click', async e=>{
    e.stopPropagation();
    const id = sw.closest('.card').dataset.id;
    await toggleTask(id);
  }));
  document.querySelectorAll('[data-add]').forEach(b=>b.addEventListener('click', ()=>{
    const which = b.dataset.add;
    if (which==='tasks') openTaskDrawer();
    else openProjectDrawer();
  }));
  bindActionButtons(document);
}

function handleAction(act, id, arg, btn){
  switch(act){
    case 'copy': return copyText(arg);
    case 'run': return runTask(id);
    case 'edit': return openTaskDrawer(id);
    case 'clone': return openTaskDrawer(id, undefined, true);
    case 'del-task': return deleteTask(id);
    case 'log': return openLog(arg, 'task');
    case 'kalog': return openLog(null, 'keepalive');
    case 'use-project': { const p=projects.find(x=>x.id===id); openTaskDrawer(null, p?.id); return; }
    case 'edit-project': return openProjectDrawer(id);
    case 'pin-project': return pinProject(id);
    case 'del-project': return deleteProject(id);
  }
}

/* ---------- Task ops ---------- */
async function toggleTask(id){
  const t = tasks.find(x=>x.id===id); if(!t) return;
  if (MODE==='demo'){ t.enabled=!t.enabled; renderAll(); toast(t.enabled?'已启用（演示）':'已停用（演示）'); return; }
  await fetch(`/api/tasks/${id}`, {method:'PUT', headers:{'content-type':'application/json'}, body:JSON.stringify({...t, enabled:!t.enabled})});
  toast(t.enabled?'已停用':'已启用'); load();
}
async function runTask(id){
  const t = tasks.find(x=>x.id===id); if(!t) return;
  if (MODE==='demo'){ t.running=true; renderAll(); toast('开始运行（演示）');
    setTimeout(()=>{ t.running=false; t.lastStatus='success'; t.lastRunAt=new Date().toISOString(); renderAll(); toast('运行完成（演示）'); }, 2200); return; }
  await fetch(`/api/tasks/${id}/run`, {method:'POST'});
  toast('已触发运行'); setTimeout(load, 700);
}
async function deleteTask(id){
  const t = tasks.find(x=>x.id===id); if(!t) return;
  if (!confirm(`删除任务「${t.name}」？`)) return;
  if (MODE==='demo'){ tasks=tasks.filter(x=>x.id!==id); renderAll(); toast('已删除（演示）'); return; }
  await fetch(`/api/tasks/${id}`, {method:'DELETE'}); toast('任务已删除'); load();
}

/* ---------- Project ops ---------- */
async function pinProject(id){
  const p = projects.find(x=>x.id===id); if(!p) return;
  if (MODE==='demo'){ p.pinned=!p.pinned; renderAll(); toast(p.pinned?'已固定（演示）':'已取消（演示）'); return; }
  await fetch(`/api/projects/${id}/pin`, {method:'POST', headers:{'content-type':'application/json'}, body:JSON.stringify({pinned:!p.pinned})});
  toast(p.pinned?'已取消常用':'已固定常用'); load();
}
async function deleteProject(id){
  const p = projects.find(x=>x.id===id); if(!p) return;
  if (!confirm(`删除项目「${p.name}」？绑定它的任务会变成手动路径。`)) return;
  if (MODE==='demo'){ projects=projects.filter(x=>x.id!==id); tasks.forEach(t=>{ if(t.projectId===id){t.projectId='';t.projectName='';} }); renderAll(); toast('已删除（演示）'); return; }
  await fetch(`/api/projects/${id}`, {method:'DELETE'}); toast('项目已删除'); load();
}

/* ---------- Drawer ---------- */
function openDrawer(){ $('scrim').classList.add('show'); $('drawer').classList.add('show'); $('drawer').setAttribute('aria-hidden','false'); }
function closeDrawer(){ $('scrim').classList.remove('show'); $('drawer').classList.remove('show'); $('drawer').setAttribute('aria-hidden','true'); }

function projectOptions(selected){
  const pinned = projects.filter(p=>p.pinned), other = projects.filter(p=>!p.pinned);
  const opt = (arr)=>arr.map(p=>`<option value="${p.id}" ${p.id===selected?'selected':''}>${p.pinned?'★ ':''}${esc(p.name)} — ${esc(homeTilde(p.path))}</option>`).join('');
  return `<option value="">不绑定项目，手动填写路径</option>`+
    (pinned.length?`<optgroup label="常用项目">${opt(pinned)}</optgroup>`:'')+
    (other.length?`<optgroup label="其他项目">${opt(other)}</optgroup>`:'');
}
function scheduleEditor(type, s={}){
  const toLocal = (v)=>{ if(!v) return ''; const d=new Date(v); if(isNaN(d)) return ''; const p=n=>String(n).padStart(2,'0'); return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; };
  if (type==='once') return `<div class="field"><label for="f-runAt">运行时间</label><input class="input" id="f-runAt" type="datetime-local" value="${toLocal(s.runAt)}" /></div>`;
  if (type==='daily') return `<div class="field"><label for="f-dailyTimes">每天时间（逗号分隔）</label><input class="input code" id="f-dailyTimes" placeholder="09:00, 13:30, 23:15" value="${esc((s.times||[]).join(', '))}" /></div>`;
  if (type==='weekly') return `<div class="field"><label for="f-weeklyDays">星期（0=周日, 逗号分隔）</label><input class="input code" id="f-weeklyDays" placeholder="1, 3, 5" value="${esc((s.days||[]).join(', '))}" /></div><div class="field"><label for="f-weeklyTimes">当天时间（逗号分隔）</label><input class="input code" id="f-weeklyTimes" placeholder="10:00, 18:00" value="${esc((s.times||[]).join(', '))}" /></div>`;
  if (type==='interval') return `<div class="field"><label for="f-intervalMinutes">间隔分钟</label><input class="input" id="f-intervalMinutes" type="number" min="1" value="${s.minutes||300}" /></div>`;
  return '';
}
function renderScheduleFields(s){ $('f-schedule-fields').innerHTML = scheduleEditor($('f-scheduleType').value, s||{}); }

let drawerImages = [];   // {name, file?, data?} — existing entries carry file, new ones carry data URL

function openTaskDrawer(id, presetProjectId, clone=false){
  const src = id ? tasks.find(x=>x.id===id) : null;
  // clone = prefill from an existing task but save as a brand-new one (empty id).
  const t = clone && src ? {...src, id:'', name:`${src.name||'任务'} 副本`} : src;
  const s = t?.schedule || {type:'manual'};
  const projId = presetProjectId ?? (t?.projectId||'');
  const presetPath = projId ? (projects.find(p=>p.id===projId)?.path||'') : (t?.cwd||'');
  const executor = t?.executor || 'claude';
  drawerImages = (src?.images||[]).map(im=>({name:im.name, file:im.file, url:taskImageUrl(src.id, im.file)}));
  $('drawerTitle').textContent = (t && !clone) ? '编辑任务' : '新建任务';
  $('drawerBody').innerHTML = `
    <input type="hidden" id="f-task-id" value="${t?.id||''}" />
    <div class="field"><label for="f-name">任务名称</label><input class="input" id="f-name" placeholder="夜间继续未完成" value="${esc(t?.name||'')}" /></div>
    <div class="field"><label for="f-executor">执行器</label><select class="select" id="f-executor">
      ${Object.entries(EXECUTORS).map(([v,c])=>`<option value="${v}" ${executor===v?'selected':''}>${esc(c.label)}</option>`).join('')}
    </select><span class="hint">切换执行器会套用其默认命令模板与登录检查；选「自定义命令」保留当前模板</span></div>
    <div class="field"><label for="f-project">绑定项目</label><select class="select" id="f-project">${projectOptions(projId)}</select><span class="hint">绑定后运行时动态使用项目当前路径</span></div>
    <div class="field"><label for="f-cwd">仓库路径（未绑定项目时使用）</label><input class="input code" id="f-cwd" placeholder="/Users/kolar/github/project" value="${esc(presetPath)}" /></div>
    <div class="field"><label for="f-prompt">任务 Prompt</label><textarea class="textarea prompt" id="f-prompt" placeholder="继续未完成的计划…">${esc(t?.prompt||'')}</textarea></div>
    <div class="field"><label>图片附件</label>
      <div class="dropzone" id="f-dropzone"><svg class="icon"><use href="#i-add"/></svg><span>点击或拖拽图片到此处 · 也可粘贴</span></div>
      <input type="file" id="f-images-input" accept="image/*" multiple hidden />
      <div class="thumbs" id="f-images-list"></div>
      <span class="hint">运行时图片路径会附加到 Prompt，由执行器读取查看</span>
    </div>
    <details class="adv" id="f-advanced">
      <summary>高级：命令模板与登录检查</summary>
      <div class="field"><label for="f-cmd">命令模板</label><input class="input code" id="f-cmd" value='${esc(t?.commandTemplate||EXECUTORS.claude.command)}' /></div>
      <div class="cmd-preview" id="f-cmd-preview"></div>
      <label class="checkrow"><input type="checkbox" id="f-authCheck" ${t?.authCheckEnabled!==false?'checked':''} />启动前检查登录状态</label>
      <div class="field-row">
        <div class="field"><label for="f-authCmd">登录检查命令</label><input class="input code" id="f-authCmd" value="${esc(t?.authCheckCommand||'claude auth status')}" /></div>
        <div class="field"><label for="f-authTimeout">登录步骤超时(秒)</label><input class="input" id="f-authTimeout" type="number" min="5" value="${t?.authTimeoutSeconds||300}" /></div>
      </div>
      <div class="field"><label for="f-authLogin">未登录时执行一次</label><input class="input code" id="f-authLogin" value="${esc(t?.authLoginCommand||'claude')}" /></div>
    </details>
    <div class="field-row">
      <div class="field"><label for="f-scheduleType">触发方式</label><select class="select" id="f-scheduleType">
        ${[['manual','仅手动'],['once','一次性'],['daily','每天指定时间'],['weekly','每周指定时间'],['interval','间隔触发']].map(([v,l])=>`<option value="${v}" ${s.type===v?'selected':''}>${l}</option>`).join('')}
      </select></div>
      <div class="field"><label for="f-maxRuntime">最长运行(分钟)</label><input class="input" id="f-maxRuntime" type="number" min="1" value="${t?.maxRuntimeMinutes||90}" /></div>
    </div>
    <div id="f-schedule-fields"></div>
    <label class="checkrow"><input type="checkbox" id="f-enabled" ${t?.enabled!==false?'checked':''} />启用自动触发</label>
  `;
  $('drawerFoot').innerHTML = `<button class="btn" id="drawerCancel">取消</button><button class="btn primary" id="drawerSave"><svg class="icon"><use href="#i-add"/></svg>保存任务</button>`;
  renderScheduleFields(s);
  renderDrawerImages();
  updateCmdPreview();
  // Surface the advanced block up-front when the stored command isn't a clean preset.
  if (executor==='custom') $('f-advanced').open = true;
  $('f-scheduleType').addEventListener('change', ()=>renderScheduleFields({type:$('f-scheduleType').value}));
  $('f-project').addEventListener('change', ()=>{ const p=projects.find(x=>x.id===$('f-project').value); if(p) $('f-cwd').value=p.path; });
  $('f-executor').addEventListener('change', applyExecutorPreset);
  $('f-cmd').addEventListener('input', updateCmdPreview);
  bindImageInputs();
  $('drawerCancel').addEventListener('click', closeDrawer);
  $('drawerSave').addEventListener('click', saveTask);
  openDrawer();
  setTimeout(()=>$('f-name').focus(), 260);
}

// Build a URL the local server can serve a stored task image from.
function taskImageUrl(taskId, file){
  if (!taskId || !file) return '';
  return `/api/task-images/${encodeURIComponent(taskId)}/${encodeURIComponent(file.split('/').pop())}`;
}

// Switching executor fills command + auth fields with that preset's defaults ('custom' leaves them).
function applyExecutorPreset(){
  const c = EXECUTORS[$('f-executor').value];
  if (!c || !c.command) return;
  $('f-cmd').value = c.command;
  $('f-authCheck').checked = !!c.authCheckEnabled;
  $('f-authCmd').value = c.authCheck || '';
  $('f-authLogin').value = c.authLogin || '';
  updateCmdPreview();
}

// Live preview + sanity-check of the resolved command template.
function updateCmdPreview(){
  const box = $('f-cmd-preview'); if (!box) return;
  const cmd = $('f-cmd').value;
  const issues = [];
  if (!/\$\{?TASK_PROMPT\}?/.test(cmd)) issues.push('未引用 $TASK_PROMPT，任务 Prompt 不会传入命令');
  if ((cmd.match(/"/g)||[]).length % 2) issues.push('双引号未闭合');
  if ((cmd.match(/'/g)||[]).length % 2) issues.push('单引号未闭合');
  box.className = 'cmd-preview' + (issues.length ? ' bad' : '');
  box.innerHTML = issues.length
    ? issues.map(i=>`⚠ ${esc(i)}`).join('<br>')
    : `✓ 运行时执行：<code>${esc(cmd)}</code>`;
}

function renderDrawerImages(){
  const box = $('f-images-list'); if (!box) return;
  box.innerHTML = drawerImages.map((im,i)=>{
    const src = im.data || im.url || '';
    return `<div class="thumb">
      <img src="${esc(src)}" alt="${esc(im.name||'')}" />
      <button class="rm" data-rm="${i}" title="移除">✕</button>
      <span class="nm">${esc(im.name||'')}</span>
    </div>`;
  }).join('');
  box.querySelectorAll('[data-rm]').forEach(b=>b.addEventListener('click', ()=>{
    drawerImages.splice(Number(b.dataset.rm),1); renderDrawerImages();
  }));
}
function addImageFiles(fileList){
  for (const f of fileList){
    if (!f.type || !f.type.startsWith('image/')) continue;
    const reader = new FileReader();
    reader.onload = ()=>{ drawerImages.push({name:f.name||'image', data:reader.result}); renderDrawerImages(); };
    reader.readAsDataURL(f);
  }
}
function bindImageInputs(){
  const zone = $('f-dropzone'), input = $('f-images-input');
  zone.addEventListener('click', ()=>input.click());
  input.addEventListener('change', ()=>{ addImageFiles(input.files); input.value=''; });
  zone.addEventListener('dragover', e=>{ e.preventDefault(); zone.classList.add('drag'); });
  zone.addEventListener('dragleave', ()=>zone.classList.remove('drag'));
  zone.addEventListener('drop', e=>{ e.preventDefault(); zone.classList.remove('drag'); addImageFiles(e.dataTransfer.files); });
  $('f-prompt').addEventListener('paste', e=>{
    const imgs = [...(e.clipboardData?.items||[])].filter(it=>it.type.startsWith('image/')).map(it=>it.getAsFile()).filter(Boolean);
    if (imgs.length){ e.preventDefault(); addImageFiles(imgs); }
  });
}

function readSchedule(){
  const type = $('f-scheduleType').value;
  const list = (v)=>v.split(',').map(x=>x.trim()).filter(Boolean);
  if (type==='once') return {type, runAt: $('f-runAt').value? new Date($('f-runAt').value).toISOString():null};
  if (type==='daily') return {type, times:list($('f-dailyTimes').value)};
  if (type==='weekly') return {type, days:list($('f-weeklyDays').value).map(Number), times:list($('f-weeklyTimes').value)};
  if (type==='interval') return {type, minutes:Number($('f-intervalMinutes').value||300)};
  return {type:'manual'};
}
async function saveTask(){
  const id = $('f-task-id').value;
  const name = $('f-name').value.trim();
  if (!name){ toast('请填写任务名称','err'); $('f-name').focus(); return; }
  const images = drawerImages.map(im=> im.file ? {name:im.name, file:im.file} : {name:im.name, data:im.data});
  const payload = {
    name, executor:$('f-executor').value, projectId:$('f-project').value, cwd:$('f-cwd').value.trim(),
    prompt:$('f-prompt').value.trim(), images,
    commandTemplate:$('f-cmd').value.trim(), authCheckEnabled:$('f-authCheck').checked,
    authCheckCommand:$('f-authCmd').value.trim(), authLoginCommand:$('f-authLogin').value.trim(),
    authTimeoutSeconds:Number($('f-authTimeout').value||300), enabled:$('f-enabled').checked,
    maxRuntimeMinutes:Number($('f-maxRuntime').value||90), schedule:readSchedule()
  };
  if (MODE==='demo'){
    const proj = projects.find(p=>p.id===payload.projectId);
    const demoImages = drawerImages.map(im=>({name:im.name, file:im.file||('（演示）'+im.name)}));
    if (id){ const i=tasks.findIndex(t=>t.id===id); tasks[i]={...tasks[i],...payload, images:demoImages, projectName:proj?.name||'', resolvedCwd:proj?.path||payload.cwd}; }
    else tasks.push({id:'demo-'+Date.now(), ...payload, images:demoImages, projectName:proj?.name||'', resolvedCwd:proj?.path||payload.cwd, running:false, lastStatus:'never', lastRunAt:null, nextRunAt:null});
    closeDrawer(); renderAll(); toast(id?'已保存（演示）':'已创建（演示）'); return;
  }
  await fetch(id?`/api/tasks/${id}`:'/api/tasks', {method:id?'PUT':'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(payload)});
  closeDrawer(); toast(id?'任务已保存':'任务已创建'); load();
}

function openProjectDrawer(id){
  const p = id ? projects.find(x=>x.id===id) : null;
  $('drawerTitle').textContent = p ? '编辑项目' : '新建项目';
  $('drawerBody').innerHTML = `
    <input type="hidden" id="f-proj-id" value="${p?.id||''}" />
    <div class="field"><label for="f-pname">项目名称</label><input class="input" id="f-pname" placeholder="my-repo" value="${esc(p?.name||'')}" /></div>
    <div class="field"><label for="f-ppath">项目地址</label><input class="input code" id="f-ppath" placeholder="/Users/kolar/github/my-repo" value="${esc(p?.path||'')}" /></div>
    <div class="field"><label for="f-pnotes">备注</label><input class="input" id="f-pnotes" placeholder="可选，例如主分支 / 用途" value="${esc(p?.notes||'')}" /></div>
    <label class="checkrow"><input type="checkbox" id="f-ppinned" ${p?.pinned?'checked':''} />固定为常用项目</label>
  `;
  $('drawerFoot').innerHTML = `<button class="btn" id="drawerCancel">取消</button><button class="btn primary" id="drawerSave"><svg class="icon"><use href="#i-add"/></svg>保存项目</button>`;
  $('drawerCancel').addEventListener('click', closeDrawer);
  $('drawerSave').addEventListener('click', saveProject);
  openDrawer();
  setTimeout(()=>$('f-pname').focus(), 260);
}
async function saveProject(){
  const id = $('f-proj-id').value;
  const name = $('f-pname').value.trim(), path = $('f-ppath').value.trim();
  if (!name || !path){ toast('请填写名称与地址','err'); return; }
  const payload = { name, path, notes:$('f-pnotes').value.trim(), pinned:$('f-ppinned').checked };
  if (MODE==='demo'){
    if (id){ const i=projects.findIndex(p=>p.id===id); projects[i]={...projects[i],...payload}; }
    else projects.push({id:'demo-p-'+Date.now(), ...payload});
    closeDrawer(); renderAll(); toast(id?'已保存（演示）':'已创建（演示）'); return;
  }
  await fetch(id?`/api/projects/${id}`:'/api/projects', {method:id?'PUT':'POST', headers:{'content-type':'application/json'}, body:JSON.stringify(payload)});
  closeDrawer(); toast(id?'项目已保存':'项目已创建'); load();
}

/* ---------- Log modal ---------- */
// Logs are written with UTC timestamps (e.g. [2026-06-01T16:42:11Z]); show them in UTC+8.
function logToUtc8(text){
  if (!text) return text;
  return text.replace(/(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})(?:\.\d+)?Z/g, (m)=>{
    const d = new Date(m); if (isNaN(d)) return m;
    const s = new Date(d.getTime() + 8*3600*1000), p = n=>String(n).padStart(2,'0');
    return `${s.getUTCFullYear()}-${p(s.getUTCMonth()+1)}-${p(s.getUTCDate())} ${p(s.getUTCHours())}:${p(s.getUTCMinutes())}:${p(s.getUTCSeconds())} +08:00`;
  });
}
async function openLog(file, kind){
  $('logModal').classList.add('show');
  $('logBody').textContent = '加载中…';
  if (kind==='keepalive'){
    $('logTitle').textContent = 'keepalive-cc-codex.log';
    if (MODE==='demo'){ $('logBody').textContent = logToUtc8(DEMO_KA_LOG); return; }
    try{ $('logBody').textContent = logToUtc8(await fetch('/api/keepalive/log').then(r=>r.text())); }
    catch{ $('logBody').textContent = '无法读取保活日志。'; }
    return;
  }
  $('logTitle').textContent = file || '日志';
  if (MODE==='demo'){ $('logBody').textContent = logToUtc8(DEMO_TASK_LOG); return; }
  try{ $('logBody').textContent = logToUtc8(await fetch('/api/logs/'+encodeURIComponent(file)).then(r=>r.text())); }
  catch{ $('logBody').textContent = '无法读取日志文件。'; }
}
function closeLog(){ $('logModal').classList.remove('show'); }

// Pop an archived card's meta + detail into a modal. Content is lifted straight
// from the rendered card so there's no second source of truth to keep in sync.
function openCardPopup(card){
  const id = card.dataset.id;
  $('popTitle').textContent = card.querySelector('.titlewrap .t')?.textContent || '详情';
  $('popBadge').innerHTML = card.querySelector('.row1 > .badge')?.outerHTML || '';
  const meta = card.querySelector('.meta')?.outerHTML || '';
  const detail = card.querySelector('.detail-in')?.innerHTML || '';
  const body = $('popBody');
  body.dataset.id = id;
  body.innerHTML = meta + detail;
  $('popModal').classList.add('show');
  bindActionButtons(body);
  // any action re-renders the board, so close the popup to avoid showing stale data
  body.querySelectorAll('[data-act]').forEach(b=>b.addEventListener('click', ()=>setTimeout(closePopup, 0)));
}
function closePopup(){ $('popModal').classList.remove('show'); }

const DEMO_TASK_LOG = `[2026-06-01T16:42:11Z] task=继续未完成
[2026-06-01T16:42:11Z] cwd=/Users/kolar/github/autophone
[2026-06-01T16:42:11Z] reason=scheduled
[2026-06-01T16:42:11Z] command=claude --print "$TASK_PROMPT" --permission-mode auto

继续未完成的计划…
已读取项目状态，定位到未完成的待办项。
[完成] 提交改动并总结。

[2026-06-01T16:47:47Z] exit code=0 signal=
（演示数据 · 实际部署时显示真实日志）`;

const DEMO_KA_LOG = `=== 2026-06-02 10:24:17 keepalive start ===
--- claude (haiku) ---
path: claude -> /Users/kolar/.local/bin/claude
Failed to authenticate. API Error: 403 Request not allowed
[claude (haiku) exit=1 elapsed=7s]
next: 2026-06-02 10:54:24 after transient failure
--- codex (gpt-5.4, low effort) ---
skip: next attempt at 2026-06-02 10:34:32
=== 2026-06-02 10:24:24 keepalive done ===
（演示数据 · 实际部署时读取 ~/.local/var/log/keepalive-cc-codex.log）`;

/* ---------- Toolbar ---------- */
function bindToolbar(){
  document.querySelectorAll('.seg').forEach(s=>s.addEventListener('click', ()=>{
    view = s.dataset.view;
    document.querySelectorAll('.seg').forEach(x=>x.setAttribute('aria-pressed', x===s));
    renderBoard();
  }));
  $('filters').addEventListener('click', e=>{
    const c = e.target.closest('[data-filter]'); if(!c) return;
    filter = c.dataset.filter; renderFilters(); renderBoard();
  });
  $('addTaskBtn').addEventListener('click', ()=>openTaskDrawer());
  $('syncBtn').addEventListener('click', async e=>{
    const b=e.currentTarget; b.disabled=true;
    try{
      if (MODE==='live') {
        const result = await fetch('/api/projects/sync', {method:'POST'}).then(r=>{
          if(!r.ok) throw new Error('sync '+r.status);
          return r.json();
        });
        await load();
        toast(`已同步 · 新增 ${result.added||0} · 更新 ${result.updated||0} · 清理 ${result.removed||0}`);
      } else {
        await load();
        toast('离线 · 演示数据');
      }
    }catch(err){
      toast(`同步失败：${err.message}`, 'err');
      await load();
    }finally{
      b.disabled=false;
    }
  });
  $('scrim').addEventListener('click', closeDrawer);
  $('drawerClose').addEventListener('click', closeDrawer);
  $('logClose').addEventListener('click', closeLog);
  $('logModal').addEventListener('click', e=>{ if(e.target===$('logModal')) closeLog(); });
  $('popClose').addEventListener('click', closePopup);
  $('popModal').addEventListener('click', e=>{ if(e.target===$('popModal')) closePopup(); });
  document.addEventListener('keydown', e=>{ if(e.key==='Escape'){ closeDrawer(); closeLog(); closePopup(); } });
}

/* ---------- Clock + countdown tick ---------- */
function tick(){
  const d = new Date(), p = n=>String(n).padStart(2,'0');
  $('clock').textContent = `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  document.querySelectorAll('[data-cd]').forEach(el=>{ const c=countdownText(+el.dataset.cd); el.textContent=c.txt; el.className='v countdown '+c.cls; });
}

/* ---------- Boot ---------- */
buildSprite();
bindToolbar();
load();
tick(); setInterval(tick, 1000);
setInterval(()=>{ if(MODE==='live' && !$('drawer').classList.contains('show')) load(); }, 12000);
