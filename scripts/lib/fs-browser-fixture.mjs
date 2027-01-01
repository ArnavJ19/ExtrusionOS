import { createServer } from 'node:http';
import { answerRecordPicker, recordPickerStub } from "./record-picker-boundary.mjs";
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import postcss from 'postcss';
import tailwindcss from 'tailwindcss';
import loadConfig from 'tailwindcss/loadConfig.js';
import { createCashFixture, cIds as ids } from './autopilot-batch3-fixture.mjs';
import { createNov7ActionsFixture } from './nov-batch7-actions-fixture.mjs';

// Local synthetic session boundary; actual forms, server actions, Zod and replayed
// SQL execute. This does not emulate Supabase Auth, Storage or signed-in staging.
export async function createFsBrowserFixture({ maintenance = false, attachments = false, energy = false, profitability = false, communications = false, catalog = false } = {}) {
  const f=await createCashFixture(), a=createNov7ActionsFixture('../../lib/actions/fs-foundation.ts');
  const lifecycle=createNov7ActionsFixture('../../lib/actions/fs-access-lifecycle.ts');
  const sources=createNov7ActionsFixture('../../lib/actions/fs-source-integrity.ts');
  const nitriding=createNov7ActionsFixture('../../lib/actions/fs-nitriding.ts');
  const references=createNov7ActionsFixture('../../lib/actions/fs-reference-health.ts');
  const configuration=createNov7ActionsFixture('../../lib/actions/company-configuration.ts');
  const fixtures=[a,lifecycle,sources,nitriding,references,configuration];
  if (maintenance) fixtures.push(createNov7ActionsFixture('../../lib/actions/maintenance.ts'));
  const energyNames=['applyEnergyCommandAction'];
  if (energy) fixtures.push(createNov7ActionsFixture('../../lib/actions/energy.ts'));
  const profitabilityNames=['acknowledgeProfitabilityAlertAction'];
  if (profitability) fixtures.push(createNov7ActionsFixture('../../lib/actions/profitability.ts'));
  const communicationNames=['markQuotationSuggestionAction','saveWhatsAppRecordAction','saveReportConfigurationAction'];
  const quotationRoute=communications ? createNov7ActionsFixture('../../app/api/ai/quotation-assistant/route.ts') : null;
  if (communications) fixtures.push(createNov7ActionsFixture('../../lib/actions/commercial-records.ts'));
  const catalogNames=['createCatalogRecordAction','technicalDrawingRegistrationAction','updateProfileWithVersioning','saveEnterpriseWorkAction'];
  const catalogRoute=catalog ? createNov7ActionsFixture('../../app/api/enterprise/data-exchange/route.ts') : null;
  if (catalog) {
    for (const name of ['catalog-records','technical-drawings','die-actions','enterprise-work']) fixtures.push(createNov7ActionsFixture(`../../lib/actions/${name}.ts`));
  }
  const attachmentNames=['technicalDocumentAttachmentAction'];
  if (attachments) {
    fixtures.push(createNov7ActionsFixture('../../lib/actions/technical-document-attachments.ts'));
  }
  if (attachments || catalog) await f.db.exec('grant usage on schema storage to authenticated; grant insert on storage.objects to authenticated;');
  let queue=Promise.resolve();
  const serialized=work=>{const result=queue.then(work);queue=result.catch(()=>{});return result;};
  const foundationNames=['createAlloySpecificationAction','approveAlloySpecificationAction','recordApprovedChemistryAction','manageStaffAccessAction','getApprovedAlloySpecificationAction','dataCenterAction'];
  const lifecycleNames=['manageStaffInvitationAction','signStaffAccessReviewAction'];
  const sourceNames=['searchPhysicalBilletLotsAction','reconcileBilletIdentityAction','approveManualWeighingAction'];
  const nitridingNames=['recordDieNitridingAction'],referenceNames=['validateReferenceRepairsAction'];
  const configurationNames=['saveCompanyConfigurationAction'];
  const maintenanceNames=['prepareMaintenanceBillAction','saveMaintenanceRecordAction','resolveMaintenanceBreakdownAction','reverseMaintenanceSpareUsageAction','readMaintenanceSpareLedgerAction','changeMaintenanceSpareCountAction','updateMaintenanceSpareMinimumAction'];
  const actionNames=[...foundationNames,...lifecycleNames,...sourceNames,...nitridingNames,...referenceNames,...configurationNames,
    ...(maintenance ? maintenanceNames : []),...(attachments ? attachmentNames : []),...(energy ? energyNames : []),
    ...(profitability ? profitabilityNames : []),...(communications ? communicationNames : []),...(catalog ? catalogNames : [])];
  const proxy=names=>names.map(name=>`export async function ${name}(...args){const input=args.length===1?args[0]:args;const result=await fetch('/action',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({name:${JSON.stringify(name)},input,actor:window.actor})});return result.json();}`).join('\n');
  const aliases={
    'next/navigation': `export const useRouter=()=>({push:href=>window.navigations.push(href),refresh:()=>{window.refreshes++}});export const usePathname=()=>location.pathname;export const useSearchParams=()=>new URLSearchParams(location.search);`,
    '@/lib/actions/record-picker':recordPickerStub('window.actor'),
    'next/link': `import React from 'react';export default function Link({children,href,...props}){return <a href={href} {...props}>{children}</a>}`,
    'sonner': `export const toast={success:message=>{document.getElementById('message').textContent=message},error:message=>{document.getElementById('message').textContent=message},warning:message=>{document.getElementById('message').textContent=message}};`,
    '@/lib/actions/fs-foundation':proxy(foundationNames),
    '@/lib/actions/fs-access-lifecycle':proxy(lifecycleNames),
    '@/lib/actions/staff-security':`export async function readStaffDevicesAction(){throw Error('Device reads use the signed-in Supabase fixture')}
      export async function manageStaffAccountSecurityAction(){throw Error('Device changes use the signed-in Supabase fixture')}`,
    '@/lib/actions/record-history':`export async function readRecordHistoryAction(){throw Error('Record history uses the signed-in Supabase fixture')}`,
    '@/lib/actions/fs-source-integrity':proxy(sourceNames),
    '@/lib/actions/fs-nitriding':proxy(nitridingNames),
    '@/lib/actions/fs-reference-health':proxy(referenceNames),
    '@/lib/actions/company-configuration':proxy(configurationNames)
  };
  if (maintenance) aliases['@/lib/actions/maintenance']=proxy(maintenanceNames);
  // The breakdown form's photo capture shares the floor kit, which reaches the autopilot gateway (a server module).
  if (maintenance) aliases['@/lib/actions/autopilot']="export async function autopilotAction(){return {success:false,error:'Floor commands are outside this browser fixture',unavailable:true}}";
  if (energy) aliases['@/lib/actions/energy']=proxy(energyNames);
  if (profitability) aliases['@/lib/actions/profitability']=proxy(profitabilityNames);
  if (communications) aliases['@/lib/actions/commercial-records']=proxy(communicationNames);
  if (catalog) {
    aliases['@/lib/actions/catalog-records']=proxy([catalogNames[0]]);
    aliases['@/lib/actions/technical-drawings']=proxy([catalogNames[1]]);
    aliases['@/lib/actions/die-actions']=proxy([catalogNames[2]]);
    aliases['@/lib/actions/fs-module-access']="export async function setModuleAccessAction(){throw Error('Module access is outside this browser fixture')}";
    aliases['@/lib/actions/enterprise-work']=proxy([catalogNames[3]]);
    aliases['next/image']="import React from 'react';export default function Image({unoptimized,...props}){return <img {...props}/>}";
  }
  if (maintenance || energy || profitability || communications || catalog) {
    aliases['@/lib/supabase/browser']=`
      export function createClient() {
        return {auth:{async getUser(){return {data:{user:{id:window.actor}},error:null}}},
          rpc(name,args) {
            if(name!=='get_profitability_summary') throw Error('Unsupported browser fixture RPC');
            const query=new URLSearchParams({actor:window.actor,dimension:args.p_dimension});
            return fetch('/profitability-summary?'+query).then(response=>response.json());
          },from(table) {
          const query = new URLSearchParams({actor:window.actor, table});
          const commercial=${communications} && ['app_users','whatsapp_templates','message_campaigns','outbound_messages','customers'].includes(table);
          const catalog=${catalog} && ['dies','aluminium_profiles','technical_drawings','technical_queries'].includes(table);
          let path=catalog?'/catalog-data':commercial?'/commercial-data':table==='profitability_alerts'?'/profitability-data':
            table.startsWith('energy_')||table==='app_users'?'/energy-data':'/maintenance-data';
          const builder = {
            select() { return this; }, order() { return this; }, limit(value) { query.set('limit',value); return this; },
            eq(field,value) { query.set(field,value); return this; },
            in(field,values) { query.set('in_'+field,values.join(',')); if(${catalog} && table==='app_users') path='/catalog-data'; return this; },
            single() { query.set('single','true'); return this; },
            maybeSingle() { return this.single(); },
            then(resolve,reject) { return fetch(path+'?'+query).then(response=>response.json()).then(resolve,reject); }
          };
          return builder;
        }};
      }`;
  }
  if (attachments) {
    aliases['@/lib/actions/technical-document-attachments']=proxy(attachmentNames);
    aliases['@/lib/actions/dispatches']="export async function updateDeliveryStatusAction(){throw Error('Delivery transition is outside this browser fixture')}";
  }
  if (attachments || catalog) {
    aliases['@/lib/utils/files']=`
      export async function uploadTenantFile(bucket,path,file) {
        const reply=await fetch('/attachment-object',{method:'POST',headers:{'content-type':'application/json'},
          body:JSON.stringify({bucket,path,actor:window.actor,size:file.size,mimetype:file.type})});
        if(!reply.ok)throw Error('Storage fixture refused the file');
      }
      export async function getSignedFileUrl(){throw Error('File download is outside this browser fixture')}
    `;
  }
  const entry=`
    import React from 'react';import {createRoot} from 'react-dom/client';
    import {AlloySpecificationForm,ApproveAlloySpecification} from './components/modules/quality/alloy-specification-form';
    import {ChemistryResultForm} from './components/modules/quality/chemistry-result-form';
    import {AccessControlClient} from './components/modules/access-control-client';
    import {AccessReviewSignature,InvitationActions} from './components/modules/settings/access-lifecycle';
    import {ManualWeighingApproval} from './components/modules/dispatches/manual-weighing-approval';
    import {BilletIdentityMap} from './components/modules/inventory/billet-identity-map';
    import {DieNitridingForm} from './components/modules/dies/die-nitriding-form';
    import {ReferenceValidation} from './components/modules/settings/reference-validation';
    import {BrandingSettingsClient} from './components/modules/branding-settings-client';
    import {SettingsClient} from './components/modules/settings-client';
    ${maintenance ? "import {MaintenanceWorkspaceClient} from './components/modules/maintenance/maintenance-workspace-client';" : ""}
    ${attachments ? "import {TechnicalDocumentUpload} from './components/modules/shared/technical-document-upload';import {DispatchDeliveryWorkflow} from './components/modules/dispatch-delivery-workflow';" : ""}
    ${energy ? "import EnergyPage from './app/(dashboard)/energy/page';" : ""}
    ${profitability ? "import ProfitabilityPage from './app/(dashboard)/profitability/page';" : ""}
    ${communications ? "import QuotationAssistantPage from './app/(dashboard)/ai/quotation-assistant/page';import WhatsAppAutomationPage from './app/(dashboard)/communications/whatsapp/page';import {ReportBuilderClient} from './components/modules/report-builder-client';" : ""}
    ${catalog ? "import {ProfileFormClient} from './components/modules/profiles/profile-form-client';import {EnterpriseFoundationClient} from './components/modules/enterprise-foundation-client';import DocumentIntelligencePage from './app/(dashboard)/documents/intelligence/page';" : ""}
    const root=createRoot(document.getElementById('app'));window.navigations=[];window.refreshes=0;
    window.mount=async(screen,actor,options={})=>{window.actor=actor;const response=await fetch('/data?actor='+actor);const data=await response.json();
      const context={role:data.role,userId:actor,companyId:data.company.id,dealerId:null};
      root.render(<main className='mx-auto max-w-4xl space-y-5 p-4' key={JSON.stringify([screen,actor,options])}><h1 className='text-xl font-bold'>FS acceptance: {screen}</h1>
        {${maintenance ? "screen==='maintenance'?<MaintenanceWorkspaceClient canReverseSpareUsage={['owner','admin'].includes(data.role)} breakdownId={options.id}/>:" : ""}
        ${energy ? "screen==='energy'?<EnergyPage/>:" : ""}
        ${profitability ? "screen==='profitability'?<ProfitabilityPage/>:" : ""}
        ${communications ? "screen==='quotation-assistant'?<QuotationAssistantPage/>:screen==='whatsapp'?<WhatsAppAutomationPage/>:screen==='report-builder'?<ReportBuilderClient companyId={data.company.id} role={data.role} initialReports={[]}/>:" : ""}
        ${catalog ? "screen==='profile'?<ProfileFormClient context={context} profileId={options.id}/>:screen==='enterprise'?<EnterpriseFoundationClient context={context} initialFlags={[]} initialBranches={[]} plans={[]} subscriptions={[]} initialNotifications={[]} initialTasks={[]} auditLogs={[]} exchangeJobs={[]} users={[]} queryErrors={[]}/>:screen==='drawings'?<DocumentIntelligencePage/>:" : ""}
        ${attachments ? "screen==='attachment'?<TechnicalDocumentUpload entityType='profile' entityId={options.id}/>:screen==='proof'?<DispatchDeliveryWorkflow dispatch={{id:options.id,dispatch_number:'Fixture',delivery_status:'dispatched',proof_of_delivery_url:null,remarks:null,last_status_changed_at:null,delivered_at:null}} history={[]} canUpdate/>:" : ""}
        screen==='branding'?<BrandingSettingsClient company={data.company} settings={data.settings}/>:screen==='settings'?<SettingsClient
          context={{role:data.role,userId:actor,companyId:'${ids.company}',dealerId:null}} company={data.company} settings={data.settings}/>:
        screen==='nitriding'?<DieNitridingForm dieId={options.id} context={{role:data.role,userId:actor,companyId:'${ids.company}',dealerId:null}} onSaved={()=>window.refreshes++}/>:screen==='references'?<ReferenceValidation/>:screen==='draft'?<AlloySpecificationForm/>:screen==='approve'?<ApproveAlloySpecification id={options.id}/>:screen==='chemistry'?<ChemistryResultForm batchId={options.batch} specification={data.specification}/>:screen==='review'?<AccessReviewSignature hash={options.hash}/>:screen==='invitation'?<InvitationActions id={options.id} status='pending'/>:screen==='weighing'?<ManualWeighingApproval sessionId={options.id} hash={options.hash}/>:screen==='mapping'?<BilletIdentityMap legacyId={options.id}/>:<AccessControlClient users={data.users} roles={data.roles} invites={[]} dealers={[]} actorId={actor} actorRole={data.role}/>}</main>);};
  `;
  const bundle=await build({stdin:{contents:entry,resolveDir:process.cwd(),sourcefile:'fs-browser.tsx',loader:'tsx'},bundle:true,write:false,format:'iife',banner:{js:'var process=globalThis.process||{env:{NODE_ENV:"production"}};'},platform:'browser',jsx:'automatic',plugins:[{name:'fs-boundaries',setup(api){
    for(const path of Object.keys(aliases)) api.onResolve({filter:new RegExp('^'+path.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'$')},()=>({path,namespace:'fs'}));
    api.onLoad({filter:/.*/,namespace:'fs'},({path})=>({contents:aliases[path],loader:'tsx',resolveDir:process.cwd()}));
  }}]});
  const css=(await postcss([tailwindcss(loadConfig(resolve('tailwind.config.ts')))]).process(readFileSync('app/globals.css','utf8'),{from:undefined})).css;
  const json=(response,status,value)=>{response.statusCode=status;response.setHeader('content-type','application/json');response.end(JSON.stringify(value));};
  const configureSession=async(selected,actor)=>{
    const user=await f.one('select company_id,role,is_active,dealer_id,full_name from app_users where id=$1',[actor]);
    selected.state.context={companyId:user?.company_id,userId:actor,role:user?.role,dealerId:user?.dealer_id??null,fullName:user?.full_name,companyName:'SYNTHETIC browser factory'};
    selected.state.authenticated=!!user?.is_active;
    selected.state.rpcHandler=async(rpc,args)=>{
      if(!/^[a-z][a-z0-9_]+$/.test(rpc)||Object.keys(args).some(key=>!/^p_[a-z0-9_]+$/.test(key)))throw Error('Unsafe fixture RPC');
      const values=Object.entries(args).map(([key,value])=>rpc==='create_catalog_records'&&key==='p_rows'?JSON.stringify(value):value);
      try {return {data:(await f.asUser(`select public.${rpc}(${Object.keys(args).map((key,n)=>key+' => $'+(n+1)).join(',')}) data`,values,actor))[0].data,error:null};}
      catch(error){return {data:null,error:{message:error.message,code:error.code}};}
    };
    return user;
  };
  const server=createServer(async(request,response)=>{
    try {
      const url=new URL(request.url,'http://127.0.0.1');
      if(url.pathname==='/bundle.js'){response.setHeader('content-type','text/javascript');response.end(bundle.outputFiles[0].text);return;}
      if(url.pathname==='/style.css'){response.setHeader('content-type','text/css');response.end(css);return;}
      if(catalogRoute && url.pathname==='/api/enterprise/data-exchange' && request.method==='POST'){
        const chunks=[]; for await(const chunk of request) chunks.push(chunk);
        const actor=request.headers['x-fixture-actor'];
        const result=await serialized(async()=>{
          await configureSession(catalogRoute,actor);
          catalogRoute.state.tableHandler=call=>runCatalogJobQuery(f,call,actor);
          if(request.headers['x-fixture-lose-rpc-reply']==='true'){
            const run=catalogRoute.state.rpcHandler;
            catalogRoute.state.rpcHandler=async(...args)=>{
              const result=await run(...args);
              return result.error?result:{data:null,error:{message:'Synthetic lost catalog reply'}};
            };
          }
          return catalogRoute.actions.POST(new Request(url,{method:'POST',body:Buffer.concat(chunks),headers:{'content-type':'application/json'}}));
        });
        return json(response,result.status,await result.json());
      }
      if(catalog && url.pathname==='/catalog-data'){
        const table=url.searchParams.get('table'), actor=url.searchParams.get('actor');
        const company=url.searchParams.get('company_id');
        const queries={
          dies:['select id,die_number,die_status from public.dies where company_id=$1 order by die_number',[company]],
          aluminium_profiles:['select * from public.aluminium_profiles where company_id=$1 and id=$2',[company,url.searchParams.get('id')]],
          technical_drawings:['select * from public.technical_drawings order by created_at desc limit 100',[]],
          technical_queries:['select * from public.technical_queries order by created_at desc limit 100',[]],
          app_users:['select id,full_name from public.app_users where id=any($1::uuid[])',[(url.searchParams.get('in_id')??'').split(',').filter(Boolean)]],
        };
        if(!Object.hasOwn(queries,table))return json(response,400,{data:null,error:{message:'Unsupported catalog fixture table'}});
        const rows=await serialized(()=>f.asUser(...queries[table],actor));
        return json(response,200,{data:url.searchParams.has('single')?rows[0]??null:rows,error:null});
      }
      if(quotationRoute && url.pathname==='/api/ai/quotation-assistant' && request.method==='POST'){
        const chunks=[]; for await(const chunk of request) chunks.push(chunk);
        const body=Buffer.concat(chunks);
        const actor=request.headers['x-fixture-actor'];
        const result=await serialized(async()=>{
          const user=await configureSession(quotationRoute,actor);
          if(user?.is_active){
            const tables=quotationRoute.state.tables;
            for(const table of ['feature_flags','company_settings_authorized','customers','aluminium_profiles','quotes_authorized']){
              tables[table]=await f.asUser(`select * from public.${table} where company_id=$1 limit 50`,[user.company_id],actor);
            }
            tables.company_settings_authorized=tables.company_settings_authorized.map(row=>({...row,allow_external_ai:false}));
          }
          return quotationRoute.actions.POST(new Request(url,{method:'POST',body,headers:{'content-type':'application/json'}}));
        });
        return json(response,result.status,await result.json());
      }
      if(communications && url.pathname==='/commercial-data'){
        const actor=url.searchParams.get('actor'), table=url.searchParams.get('table');
        const queries={
          app_users:'select company_id,role from public.app_users where id=$1',
          whatsapp_templates:'select * from public.whatsapp_templates where company_id=$1 order by updated_at desc limit 100',
          message_campaigns:`select c.*, case when t.id is not null then jsonb_build_object('template_name',t.template_name) end whatsapp_templates
            from public.message_campaigns c left join public.whatsapp_templates t on (t.company_id,t.id)=(c.company_id,c.template_id)
            where c.company_id=$1 order by c.created_at desc limit 100`,
          outbound_messages:`select m.*, case when t.id is not null then jsonb_build_object('template_name',t.template_name) end whatsapp_templates,
            case when c.id is not null then jsonb_build_object('customer_name',c.customer_name,'company_name',c.company_name) end customers
            from public.outbound_messages m left join public.whatsapp_templates t on (t.company_id,t.id)=(m.company_id,m.template_id)
            left join public.customers c on (c.company_id,c.id)=(m.company_id,m.customer_id)
            where m.company_id=$1 and m.channel='whatsapp' order by m.created_at desc limit 100`,
          customers:'select * from public.customers where company_id=$1 and is_active order by customer_name limit 300',
        };
        if(!Object.hasOwn(queries,table))return json(response,400,{data:null,error:{message:'Unsupported communications fixture table'}});
        const rows=await serialized(()=>f.asUser(queries[table],[table==='app_users'?actor:url.searchParams.get('company_id')],actor));
        return json(response,200,{data:url.searchParams.has('single')?rows[0]??null:rows,error:null});
      }
      if(profitability && url.pathname==='/profitability-summary'){
        const actor=url.searchParams.get('actor'), dimension=url.searchParams.get('dimension');
        const [{data}]=await serialized(()=>f.asUser('select public.get_profitability_summary($1) data',[dimension],actor));
        return json(response,200,{data,error:null});
      }
      if(profitability && url.pathname==='/profitability-data'){
        const data=await serialized(()=>f.asUser('select * from public.profitability_alerts order by created_at desc limit 300',[],url.searchParams.get('actor')));
        return json(response,200,{data,error:null});
      }
      if(url.pathname==='/record-picker'){
        const chunks=[]; for await(const chunk of request) chunks.push(chunk);
        const body=JSON.parse(Buffer.concat(chunks).toString('utf8'));
        return json(response,200,await serialized(()=>answerRecordPicker(f,body)));
      }
      if(energy && url.pathname==='/energy-data'){
        const actor=url.searchParams.get('actor'), table=url.searchParams.get('table');
        const company=url.searchParams.get('company_id');
        const queries={
          app_users:'select company_id from public.app_users where id=$1',
          energy_readings:'select to_jsonb(r) data from public.energy_readings r where company_id=$1 and ($2::date is null or reading_date=$2::date) order by reading_date desc, created_at desc limit 500',
          energy_sources:'select * from public.energy_sources where company_id=$1 order by source_name',
        };
        if(!Object.hasOwn(queries,table)) return json(response,400,{data:null,error:{message:'Unsupported energy fixture table'}});
        const rows=await serialized(()=>f.asUser(queries[table],table==='energy_readings'?[company,url.searchParams.get('reading_date')]:[table==='app_users'?actor:company],actor));
        const data=table==='energy_readings'?rows.map(row=>row.data):rows;
        return json(response,200,{data:url.searchParams.has('single')?data[0]??null:data,error:null});
      }
      if((attachments || catalog) && url.pathname==='/attachment-object'){
        const chunks=[]; for await(const chunk of request) chunks.push(chunk);
        const {bucket,path,actor,size,mimetype}=JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if(!((attachments && bucket==='documents') || (catalog && bucket==='technical-drawings'))) {
          return json(response,400,{error:'Unsupported attachment fixture bucket'});
        }
        await serialized(()=>f.asUser(
          "insert into storage.objects(bucket_id,name,owner,metadata) values($1,$2,$3,$4)",
          [bucket,path,actor,{size,mimetype}],actor));
        return json(response,201,{});
      }
      if(maintenance && url.pathname==='/maintenance-data'){
        const table=url.searchParams.get('table'), actor=url.searchParams.get('actor');
        if(!['maintenance_schedules','breakdown_logs','maintenance_spare_parts','breakdown_spare_part_usage','machines'].includes(table)){
          return json(response,400,{data:null,error:{message:'Unsupported maintenance fixture table'}});
        }
        const data=await serialized(async()=>{
          const params=[], filters=[];
          if(table==='breakdown_logs' && url.searchParams.has('id')) {
            params.push(url.searchParams.get('id')); filters.push('r.id=$1');
          } else if(table==='breakdown_spare_part_usage' && url.searchParams.has('breakdown_id')) {
            params.push(url.searchParams.get('breakdown_id')); filters.push('r.breakdown_id=$1');
          } else if(table==='maintenance_spare_parts') filters.push('r.is_active');
          const usage=table==='breakdown_spare_part_usage';
          const columns=usage?"r.*,case when p.id is not null then jsonb_build_object('part_code',p.part_code,'part_name',p.part_name,'unit',p.unit) end maintenance_spare_parts":"r.*";
          const join=usage?"left join public.maintenance_spare_parts p on (p.company_id,p.id)=(r.company_id,r.spare_part_id)":"";
          const limit=Math.min(1000,Math.max(1,Number.parseInt(url.searchParams.get('limit'),10)||300));
          return f.asUser(`select ${columns} from public.${table} r ${join} ${filters.length?'where '+filters.join(' and '):''} order by r.id limit ${limit}`,params,actor);
        });
        return json(response,200,{data,error:null});
      }
      if(url.pathname==='/data'){
        const data=await serialized(async()=>({
          role:(await f.one('select role from app_users where id=$1',[url.searchParams.get('actor')]))?.role,
          users:(await f.db.query('select id,full_name,email,role,is_active from app_users where id=any($1::uuid[])',[ [ids.owner,ids.sales] ])).rows,
          roles:(await f.db.query('select id,role_key,name,is_active,is_system from roles where company_id=$1',[ids.company])).rows,
          specification:await f.one("select id,alloy,revision,source_reference,limits,status,approved_by,approved_at from alloy_specifications where company_id=$1 and alloy='6063' and status='approved'",[ids.company]),
          company:await f.one('select * from companies where id=$1',[ids.company]),
          settings:await f.one('select * from company_settings where company_id=$1',[ids.company])??null
        })); json(response,200,data);return;
      }
      if(url.pathname==='/action'){
        const chunks=[];for await(const chunk of request)chunks.push(chunk);
        const {name,input,actor}=JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if(!actionNames.includes(name))return json(response,400,{success:false,error:'Unsupported fixture action'});
        const result=await serialized(async()=>{
          const selected=fixtures.find(value=>typeof value.actions[name]==='function');
          const user=await configureSession(selected,actor);
          selected.state.tables.alloy_specifications=(await f.db.query('select * from alloy_specifications')).rows;
          if(name==='searchPhysicalBilletLotsAction')for(const table of ['foundry_batches','outsourced_billet_batches'])selected.state.tables[table]=(await f.db.query(`select id,company_id,batch_number,alloy,temper,billet_diameter_mm,billet_length_mm from ${table}`)).rows;
          if(name==='markQuotationSuggestionAction' && user?.is_active){
            selected.state.tables.quote_suggestions=await f.asUser('select id,company_id,status from public.quote_suggestions where company_id=$1',[user.company_id],actor);
          }
          return ['recordDieNitridingAction','updateProfileWithVersioning'].includes(name)
            ? selected.actions[name](...input) : selected.actions[name](input);
        });json(response,200,result);return;
      }
      response.setHeader('content-type','text/html');response.end(`<!doctype html><html lang='en'><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'><title>FS isolated acceptance</title><link rel='stylesheet' href='/style.css'></head><body><p id='message' role='status'></p><div id='app'></div><script src='/bundle.js'></script></body></html>`);
    } catch(error){json(response,500,{success:false,error:error.message});}
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  return {f,base:`http://127.0.0.1:${server.address().port}`,start:()=>serialized(()=>f.start()),rollback:()=>serialized(()=>f.rollback()),
    close:async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await f.close();}};
}

async function runCatalogJobQuery(fixture, call, actor) {
  if (call.table !== 'data_exchange_jobs') throw Error('Catalog fixture expects writes through create_catalog_records');
  const filters=Object.fromEntries(call.filters.map(([,key,value])=>[key,value]));
  const lookup=[filters.id,filters.company_id];
  try {
    let rows;
    if (call.insert) {
      const {id,company_id,job_type,module_name,status,started_by,started_at}=call.insert;
      rows=await fixture.asUser(`insert into public.data_exchange_jobs(company_id,job_type,module_name,status,started_by,started_at,id)
        values($1,$2,$3,$4,$5,$6,coalesce($7,gen_random_uuid())) returning *`,[company_id,job_type,module_name,status,started_by,started_at,id??null],actor);
    } else if (call.update) {
      const {status,error_message,completed_at}=call.update;
      rows=await fixture.asUser(`update public.data_exchange_jobs set status=$4,error_message=$5,completed_at=$6
        where id=$1 and company_id=$2 and status=$3 returning *`,[...lookup,filters.status,status,error_message,completed_at],actor);
    } else {
      rows=await fixture.asUser(`select * from public.data_exchange_jobs where id=$1 and company_id=$2
        and ($3::uuid is null or started_by=$3) and ($4::text is null or module_name=$4) and ($5::text is null or job_type=$5)`,
        [...lookup,filters.started_by??null,filters.module_name??null,filters.job_type??null],actor);
    }
    return {data:rows[0]??null,error:null};
  } catch(error) {
    return {data:null,error:{message:error.message,code:error.code}};
  }
}
