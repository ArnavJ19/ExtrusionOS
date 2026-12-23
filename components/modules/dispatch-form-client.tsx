"use client";

import { useEffect, useMemo, useRef, useState, useTransition, type KeyboardEvent as ReactKeyboardEvent } from "react";
import {z} from "zod";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Copy, Plus, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { SearchableSelect } from "@/components/ui/searchable-select";
import { getDispatchSourcesAction, saveDispatchAction } from "@/lib/actions/dispatches";
import { FINANCE_HELD_MESSAGE } from "@/lib/workflow/dispatch-orchestration";
import { LineHeader, selectNumberOnFocus } from "@/components/forms/line-entry";
import { hasDuplicates, warnDuplicates } from "@/components/modules/order-to-cash/duplicate-warning";
import { dispatchOrderBalanceAction } from "@/lib/actions/dispatch-order-balance";
import { createClient } from "@/lib/supabase/browser";
import { getBusinessDateBoundaries } from "@/lib/utils/business-date";
import { formatWeight } from "@/lib/utils/format";
import {readDispatchOrderOptions,readDispatchPreparationSources,readDispatchManifest,type DispatchPreparationSource} from "@/lib/dispatches/preparation";
import { buildDispatchReview, projectOrderRemainder, type DispatchOrderBalance } from "@/lib/dispatches/review";
import { ReviewDialog } from "@/components/ui/review-dialog";
import { TaskGuidance } from "@/components/forms/task-guidance";
import type { SessionContext } from "@/types/app";
import { DispatchDraftRecovery, useDispatchDraft } from "@/components/forms/dispatch-draft-recovery";
import { OrderDeliveryContext } from "@/components/modules/dispatches/order-delivery-context";
import { PreparedBundlePicker } from "@/components/modules/dispatches/physical-bundles";
import { RepeatPreviousPicker, type RepeatSource } from "@/components/forms/repeat-previous-picker";
import { repeatLineageFields } from "@/lib/forms/repeat-previous";
import { BundlePaste } from "@/components/modules/dispatches/bundle-paste";
import { duplicateBundleLine, type BundleLine } from "@/lib/forms/line-paste";
import { formatFixedDecimal } from "@/lib/utils/fixed-decimal";
import { measureDispatchBundle, summarizeDispatchBundles } from "@/lib/calculations/dispatch-measurements";


type OrderOption = { value: string; label: string };
type SourceState = {orderId:string;status:"loading"|"ready"|"error";rows:DispatchPreparationSource[];error:string|null;qualityNotice?:string};
type OrderState = {search:string;status:"loading"|"ready"|"error";rows:OrderOption[];error:string|null};
type BundleRow = {
  key: string;
  bundle_number: string;
  source_line_id: string;
  number_of_pieces: string;
  net_length_m: string;
  gross_weight_kg: string;
  tare_weight_kg: string;
};

function newBundle(): BundleRow {
  return { key: crypto.randomUUID(), bundle_number: "", source_line_id: "", number_of_pieces: "", net_length_m: "", gross_weight_kg: "", tare_weight_kg: "" };
}

// One row per tagged bundle on wide screens; the same cells stack on tablets and phones.
const bundleGrid = "xl:grid-cols-[1.5rem_9rem_minmax(0,1fr)_5rem_6rem_6rem_5.5rem_5rem]";

export function DispatchFormClient({ context, initialOrderId }: { context: SessionContext; initialOrderId?: string }) {
  return <DispatchPreparationForm key={JSON.stringify([context.companyId, context.userId, context.role, initialOrderId])} context={context} initialOrderId={initialOrderId} />;
}

function DispatchPreparationForm({context, initialOrderId}:{context:SessionContext; initialOrderId?:string}) {
  const router = useRouter();
  const supabase = useMemo(() => createClient(), []);
  const [orderState, setOrderState] = useState<OrderState>({search:"",status:"loading",rows:[],error:null});
  const [orderId, setOrderId] = useState("");
  const [orderSearch, setOrderSearch] = useState("");
  const [sourceState,setSourceState]=useState<SourceState|null>(null);
  const [orderRetry,setOrderRetry]=useState(0);
  const [sourceRetry,setSourceRetry]=useState(0);
  const [submitError,setSubmitError]=useState<string|null>(null);
  const [confirmationUnknown,setConfirmationUnknown]=useState(false);
  const [savedId,setSavedId]=useState<string|null>(null);
  const [held,setHeld]=useState(false);
  const selectedOrderId=useRef("");
  const saving=useRef(false);
  const mounted=useRef(true);
  const [bundles, setBundles] = useState<BundleRow[]>([newBundle()]);
  const [dispatchDate, setDispatchDate] = useState(() => getBusinessDateBoundaries().today);
  const [transporterName, setTransporterName] = useState("");
  const [vehicleNumber, setVehicleNumber] = useState("");
  const [driverName, setDriverName] = useState("");
  const [driverPhone, setDriverPhone] = useState("");
  const [ewayBillNumber, setEwayBillNumber] = useState("");
  const [lrNumber, setLrNumber] = useState("");
  const [remarks, setRemarks] = useState("");
  const [pending, startTransition] = useTransition();
  const [initializing, setInitializing] = useState(Boolean(initialOrderId));
  const [initialOption, setInitialOption] = useState<OrderOption | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const reviewingRef = useRef(false);
  const [review, setReview] = useState<{ manifest: ReturnType<typeof buildDispatchReview>; fingerprint: string; orderBalance: DispatchOrderBalance } | null>(null);
  // NOV-009: transport details repeated from a previous dispatch; bundles and documents are never copied.
  const [repeatSource, setRepeatSource] = useState<RepeatSource | null>(null);
  const draft = useDispatchDraft(context, { orderId, dispatchDate, transporterName, vehicleNumber, driverName, driverPhone,
    ewayBillNumber, lrNumber, remarks, bundles }, (value) => {
    selectedOrderId.current = value.orderId; setOrderId(value.orderId); setInitialOption(null);
    setDispatchDate(value.dispatchDate); setTransporterName(value.transporterName); setVehicleNumber(value.vehicleNumber);
    setDriverName(value.driverName); setDriverPhone(value.driverPhone); setEwayBillNumber(value.ewayBillNumber);
    setLrNumber(value.lrNumber); setRemarks(value.remarks); setBundles(value.bundles); setSourceState(null);
    setSourceRetry(current => current + 1); setReview(null); setSubmitError(null);
  });

  useEffect(() => {
    if (!initialOrderId) return;
    let cancelled = false;
    async function loadInitialOrder() {
      try {
        const id = z.string().guid().parse(initialOrderId);
        const result = await supabase.from("orders_authorized").select("id, order_number, customer_name, company_name").eq("company_id", context.companyId).eq("id", id).neq("current_stage", "cancelled").maybeSingle();
        if (cancelled) return;
        if (result.error || !result.data) throw new Error("Unavailable");
        if (selectedOrderId.current && selectedOrderId.current !== id) return;
        const option = readDispatchOrderOptions([result.data])[0];
        setInitialOption(option); selectedOrderId.current = id; setOrderId(id);
      } catch { if (!cancelled) setSubmitError("The linked order is unavailable. Select a permitted current order before preparing dispatch."); }
      finally { if (!cancelled) setInitializing(false); }
    }
    void loadInitialOrder();
    return () => { cancelled = true; };
  }, [initialOrderId, context.companyId, supabase]);

  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);

  useEffect(() => {
    let cancelled=false;
    setOrderState({search:orderSearch,status:"loading",rows:[],error:null});
    const timer = setTimeout(async () => {
      try {
        if(orderSearch.length>100)throw new Error("Search too long");
        let query = supabase
        .from("orders_authorized")
        .select("id, order_number, customer_name, company_name, quote_number")
        .eq("company_id", context.companyId)
        .neq("current_stage", "cancelled")
        .order("order_date", { ascending: false })
        .order("id",{ascending:true})
        .limit(50);
        const search = orderSearch.trim().replace(/[^a-zA-Z0-9 _\-/]/g, "");
        if (search) query = query.or(`order_number.ilike.%${search}%,quote_number.ilike.%${search}%`);
        const {data,error}=await query;
        if(cancelled)return;
        if(error)throw error;
        setOrderState({search:orderSearch,status:"ready",rows:readDispatchOrderOptions(data),error:null});
      }catch{
        if(!cancelled)setOrderState({search:orderSearch,status:"error",rows:[],error:orderSearch.length>100?"Enter an order search of at most 100 characters.":"Order choices are unavailable. Retry the order search."});
      }
    }, 250);
    return () => {cancelled=true;clearTimeout(timer);};
  }, [context.companyId, orderSearch, orderRetry, supabase]);

  useEffect(() => {
    let cancelled=false;
    if(!orderId)return;
    setSourceState({orderId,status:"loading",rows:[],error:null});
    async function load(){
      try{
        const result=await getDispatchSourcesAction(orderId);
        if(cancelled||selectedOrderId.current!==orderId)return;
        if (!result.success) {
          setSourceState({orderId,status:"error",rows:[],error:result.error||"Dispatch sources are unavailable."});
          return;
        }
        setSourceState({orderId,status:"ready",rows:readDispatchPreparationSources(result),error:null,qualityNotice:result.qualityNotice});
      }catch{
        if(!cancelled&&selectedOrderId.current===orderId)setSourceState({orderId,status:"error",rows:[],error:"Could not verify dispatch sources. Retry the source check."});
      }
    }
    void load();
    return()=>{cancelled=true;};
  }, [orderId,sourceRetry]);

  const sourceReady=Boolean(orderId&&sourceState?.orderId===orderId&&sourceState.status==="ready");
  const sources=sourceReady?sourceState!.rows:[];
  const loadingSources=Boolean(orderId&&(!sourceState||sourceState.orderId!==orderId||sourceState.status==="loading"));
  const sourceError=sourceState?.orderId===orderId&&sourceState.status==="error"?sourceState.error:null;
  const searchingOrders=orderState.search!==orderSearch||orderState.status==="loading";
  const loadedOrders=orderState.search===orderSearch&&orderState.status==="ready"?orderState.rows:[];
  const orders=initialOption&&!loadedOrders.some((order)=>order.value===initialOption.value)?[initialOption,...loadedOrders]:loadedOrders;
  const orderError=orderState.search===orderSearch&&orderState.status==="error"?orderState.error:null;
  const locked=pending||confirmationUnknown||Boolean(savedId)||reviewing||initializing;
  const fingerprint=JSON.stringify({orderId,bundles,dispatchDate,transporterName,vehicleNumber,driverName,driverPhone,ewayBillNumber,lrNumber,remarks});

  function selectOrder(value:string){
    if(saving.current||locked||value===selectedOrderId.current)return;
    if(value&&!orders.some(order=>order.value===value))return;
    selectedOrderId.current=value;setOrderId(value);setSourceState(null);setBundles([newBundle()]);setSubmitError(null);
    if(!value)setOrderSearch("");
  }
  function applyRepeat(source: RepeatSource) {
    if (saving.current || locked) return;
    const values = source.draft.values;
    setTransporterName(values.transporter_name ?? ""); setVehicleNumber((values.vehicle_number ?? "").toUpperCase());
    setDriverName(values.driver_name ?? ""); setDriverPhone(values.driver_phone ?? "");
    if (source.draft.refreshed.dispatch_date) setDispatchDate(source.draft.refreshed.dispatch_date);
    setEwayBillNumber(""); setLrNumber(""); setReview(null); setSubmitError(null);
    if (values.order_id && values.order_id !== selectedOrderId.current) {
      selectedOrderId.current = values.order_id; setOrderId(values.order_id);
      setInitialOption({ value: values.order_id, label: source.labels.order_id ?? "Previous order" }); setSourceState(null); setBundles([newBundle()]);
    }
    setRepeatSource(source);
  }
  function searchOrders(search:string){
    if(saving.current||locked)return;
    selectedOrderId.current="";setOrderId("");setInitialOption(null);setSourceState(null);setBundles([newBundle()]);setSubmitError(null);setOrderSearch(search);
  }
  function retrySources(){
    if(saving.current||locked||!orderId)return;
    setSourceState(null);setBundles([newBundle()]);setSubmitError(null);setSourceRetry(value=>value+1);
  }
  let manifestError: string | null = null;
  let measuredBundles: ReturnType<typeof readDispatchManifest> = [];
  let totals: ReturnType<typeof summarizeDispatchBundles> | null = null;
  if (sourceReady) {
    try {
      measuredBundles = readDispatchManifest(sources, context.companyId, orderId, bundles);
      totals = summarizeDispatchBundles(measuredBundles);
    } catch (error) { manifestError = error instanceof Error ? error.message : "Check the bundle measurements."; }
  }
  const canSubmit=sourceReady&&sources.length>0&&!manifestError&&!locked;

  const sourceOptions = sources.map((source) => ({
    value: source.id,
    label: `${source.profileLabel} | ${source.sourceKind.replace(/_/g, " ")} ${source.sourceLabel} | ${formatWeight(source.availableWeightKg)}`,
    // AP-025: a scanned stock bundle or production job label picks this source.
    scanIds: [source.id, source.stockBatchId].filter(Boolean)
  }));

  function updateBundle(key: string, field: keyof Omit<BundleRow, "key">, value: string) {
    setBundles((current) => current.map((bundle) => bundle.key === key ? { ...bundle, [field]: value } : bundle));
  }
  // NOV-011: appended rows replace the single blank starter row; existing entries are never overwritten.
  function appendBundles(lines: BundleLine[]) {
    setBundles((current) => [...current.filter((row) => row.bundle_number || row.source_line_id || row.number_of_pieces || row.gross_weight_kg), ...lines.map((line) => ({ key: crypto.randomUUID(), ...line }))]);
    setReview(null); setSubmitError(null);
  }
  function duplicateBundle(key: string) {
    setBundles((current) => { const index = current.findIndex((row) => row.key === key); if (index < 0) return current;
      const copy = { key: crypto.randomUUID(), ...duplicateBundleLine(current[index]) }; return [...current.slice(0, index + 1), copy, ...current.slice(index + 1)]; });
    setReview(null);
  }
  // Enter moves to the same field of the next bundle, adding a bundle after the last one.
  function bundleKeyDown(event: ReactKeyboardEvent<HTMLInputElement>, index: number, field: string) {
    if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
    event.preventDefault();
    const focusNext = () => document.querySelector<HTMLInputElement>(`[data-bundle-row="${index + 1}"][data-bundle-field="${field}"]`)?.focus();
    if (index + 1 < bundles.length) { focusNext(); return; }
    if (!sourceReady || !sources.length) return;
    setBundles((current) => [...current, newBundle()]);
    requestAnimationFrame(() => requestAnimationFrame(focusNext));
  }
  const nav = (index: number, field: string) => ({ "data-bundle-row": index, "data-bundle-field": field, onKeyDown: (event: ReactKeyboardEvent<HTMLInputElement>) => bundleKeyDown(event, index, field), enterKeyHint: "next" as const });

  async function prepareReview() {
    if (saving.current || reviewingRef.current || locked) return;
    reviewingRef.current = true; setReviewing(true); setSubmitError(null);
    try {
      const [result, orderResult] = await Promise.all([getDispatchSourcesAction(orderId), dispatchOrderBalanceAction(orderId)]);
      if (!mounted.current || selectedOrderId.current !== orderId) return;
      if (!result.success) throw new Error(result.error || "Could not recheck dispatch sources.");
      if (!orderResult.success) throw new Error(orderResult.error);
      if (orderResult.balance.orderId !== orderId) throw new Error("Order quantities do not match this load. Select the order again.");
      const latest = readDispatchPreparationSources(result);
      const manifest = buildDispatchReview(latest, context.companyId, orderId, bundles);
      setSourceState({ orderId, status: "ready", rows: latest, error: null, qualityNotice: result.qualityNotice });
      setReview({ manifest, fingerprint, orderBalance: orderResult.balance });
    } catch (error) { if (mounted.current) setSubmitError(error instanceof Error ? error.message : "Dispatch preview is unavailable. Recheck the source before confirming."); }
    finally { reviewingRef.current = false; if (mounted.current) setReviewing(false); }
  }

  function submit(confirmDuplicate = false) {
    if(saving.current||locked)return;
    if (!review || review.fingerprint !== fingerprint) { setReview(null); setSubmitError("The load changed. Review this dispatch again before confirming."); return; }
    if(!sourceReady||selectedOrderId.current!==orderId)return setSubmitError("Select an order and wait for its current source check.");
    let verifiedBundles;
    try{verifiedBundles=readDispatchManifest(sources,context.companyId,orderId,bundles);}
    catch(error){setSubmitError(error instanceof Error?error.message:"Check the bundle measurements.");return;}
    saving.current=true;setSubmitError(null);
    startTransition(async () => {
      try{
        const currentOrder = await dispatchOrderBalanceAction(orderId);
        if (!mounted.current) return;
        if (!currentOrder.success) { setReview(null); setSubmitError(currentOrder.error); return; }
        if (currentOrder.balance.orderId !== orderId) { setReview(null); setSubmitError("Order quantities do not match this load. Review dispatch again."); return; }
        if (JSON.stringify(currentOrder.balance) !== JSON.stringify(review.orderBalance)) {
          setReview({ ...review, orderBalance: currentOrder.balance });
          setSubmitError("Order or shipped quantities changed. Check the updated preview before confirming again.");
          return;
        }
        const result = await saveDispatchAction({
        order_id: orderId,
        dispatch_date: dispatchDate,
        transporter_name: transporterName,
        vehicle_number: vehicleNumber.toUpperCase(),
        driver_name: driverName,
        driver_phone: driverPhone,
        eway_bill_number: ewayBillNumber,
        lr_number: lrNumber,
        delivery_status: "pending",
        proof_of_delivery_url: "",
        packing_list_url: "",
        remarks,
        bundles: verifiedBundles,
        ...(confirmDuplicate ? { confirm_duplicate: { confirmed: true } } : {})
      });
        if(!mounted.current)return;
        if(hasDuplicates(result)){setSubmitError(result.error);warnDuplicates(result.duplicates,()=>submit(true),href=>router.push(href));return;}
        if(result?.success===false){setReview(null);setSubmitError(result.error||"Could not record dispatch.");return;}
        const confirmation=z.object({success:z.literal(true),dispatchId:z.string().guid(),held:z.literal("finance").optional()}).parse(result);
        setSavedId(confirmation.dispatchId);
        setHeld(confirmation.held==="finance");
        if (repeatSource) {
          const fields = repeatLineageFields("dispatches", repeatSource.draft.copied, { order_id: orderId, transporter_name: transporterName, vehicle_number: vehicleNumber.toUpperCase(), driver_name: driverName, driver_phone: driverPhone }, { ...repeatSource.draft.values, vehicle_number: (repeatSource.draft.values.vehicle_number ?? "").toUpperCase() });
          // The lineage is informational; a failure never undoes the recorded dispatch.
          if (fields.length) await supabase.rpc("record_repeat_link" as any, { p_resource: "dispatches", p_source: repeatSource.id, p_target: confirmation.dispatchId, p_fields: fields } as any).then(() => undefined, () => undefined);
        }
        draft.confirmed();
        setReview(null);
        if(confirmation.held==="finance"){toast.warning(FINANCE_HELD_MESSAGE);router.push(`/dispatches/clearance/${confirmation.dispatchId}`);router.refresh();return;}
        toast.success("Manifest approved for loading");
        router.push(`/dispatches/${confirmation.dispatchId}/load`);router.refresh();
      }catch{
        if(mounted.current){setReview(null);setConfirmationUnknown(true);setSubmitError("Dispatch confirmation could not be received. Check dispatch records before trying again.");}
      }finally{saving.current=false;}
    });
  }

  return (
    <div className="space-y-6">
      <div>
        <Link href="/dispatches" className="mb-3 inline-flex items-center gap-2 text-sm font-semibold text-neutral-500 hover:text-neutral-950"><ArrowLeft className="h-4 w-4" /> Back to dispatches</Link>
        <h1 className="text-3xl font-black tracking-tight text-slate-950">Prepare Dispatch Manifest</h1>
        <p className="mt-2 max-w-4xl text-sm font-medium leading-6 text-slate-500">Choose each measured bundle and its released material source. Approve the expected load, then scan the bundles as they go onto the vehicle.</p>
      </div>

      <TaskGuidance task="dispatch" />
      <DispatchDraftRecovery draft={draft} />
      {orderId ? <OrderDeliveryContext key={orderId} orderId={orderId} /> : null}
      {initializing ? <p role="status" className="text-sm">Checking the linked order...</p> : null}

      <fieldset disabled={locked} className="min-w-0 space-y-6">
      <RepeatPreviousPicker family="dispatches" context={context} disabled={locked} onApply={applyRepeat} />
      {repeatSource?.draft.warnings.length ? <ul role="status" aria-label="Check before loading" className="space-y-1 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-950">{repeatSource.draft.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul> : null}
      {orderId ? <PreparedBundlePicker key={orderId} orderId={orderId} onPick={bundle => {
        if (bundles.some(row => row.bundle_number.trim().toUpperCase() === bundle.bundle_number.trim().toUpperCase())) {
          setSubmitError("That physical bundle is already on this load."); return;
        }
        const row: BundleRow = { key: bundle.id, bundle_number: bundle.bundle_number, source_line_id: bundle.source_line_id,
          number_of_pieces: String(bundle.number_of_pieces), net_length_m: String(bundle.net_length_m), gross_weight_kg: String(bundle.gross_weight_kg), tare_weight_kg: String(bundle.tare_weight_kg) };
        setBundles(current => current.length === 1 && !current[0].bundle_number && !current[0].source_line_id ? [row] : [...current, row]); setSubmitError(null);
      }} /> : null}
      <Card>
        <CardHeader><h2 className="section-title">Order and Vehicle</h2></CardHeader>
        <CardContent className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          <label className="block space-y-1.5 md:col-span-2"><span className="form-label">Order *</span><SearchableSelect value={orderId} options={orders} onChange={selectOrder} onSearchChange={searchOrders} searching={searchingOrders} disabled={locked} emptyText={orderError?"Order choices unavailable":"No matching orders"} placeholder="Search order or customer PO" /></label>
          {orderError?<div role="alert" className="space-y-2 rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-800 md:col-span-2 xl:col-span-3"><p>{orderError}</p><Button type="button" variant="secondary" onClick={()=>{setOrderState({search:orderSearch,status:"loading",rows:[],error:null});setOrderRetry(value=>value+1);}}>Retry order search</Button></div>:null}
          <label className="block space-y-1.5"><span className="form-label">Dispatch date *</span><input className="form-input" type="date" value={dispatchDate} onChange={(event) => setDispatchDate(event.target.value)} /></label>
          <label className="block space-y-1.5"><span className="form-label">Transporter</span><input className="form-input" value={transporterName} onChange={(event) => setTransporterName(event.target.value)} /></label>
          <label className="block space-y-1.5"><span className="form-label">Vehicle number</span><input className="form-input" value={vehicleNumber} onChange={(event) => setVehicleNumber(event.target.value.toUpperCase())} /></label>
          <label className="block space-y-1.5"><span className="form-label">Driver</span><input className="form-input" value={driverName} onChange={(event) => setDriverName(event.target.value)} /></label>
          <label className="block space-y-1.5"><span className="form-label">Driver phone</span><input className="form-input" value={driverPhone} onChange={(event) => setDriverPhone(event.target.value)} /></label>
          <label className="block space-y-1.5"><span className="form-label">E-way bill</span><input className="form-input" value={ewayBillNumber} onChange={(event) => setEwayBillNumber(event.target.value)} /></label>
          <label className="block space-y-1.5"><span className="form-label">LR number</span><input className="form-input" value={lrNumber} onChange={(event) => setLrNumber(event.target.value)} /></label>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between"><div><h2 className="section-title">Operator-Verified Bundle Manifest</h2><p className="mt-1 text-sm font-medium text-slate-500">Enter one row for each tagged bundle expected on the vehicle.</p></div><div className="flex flex-wrap gap-2">{sourceReady?<Button type="button" variant="secondary" onClick={retrySources}>Refresh sources</Button>:null}<Button type="button" variant="secondary" disabled={!sourceReady || !sources.length} onClick={() => setBundles((current) => [...current, newBundle()])}><Plus className="mr-2 h-4 w-4" /> Add bundle</Button></div></div></CardHeader>
        <CardContent className="space-y-4">
          {sourceError ? <div role="alert" className="space-y-2 rounded-2xl border border-red-200 bg-red-50 p-4 text-sm font-semibold text-red-800"><p>{sourceError}</p><Button type="button" variant="secondary" onClick={retrySources}>Retry source check</Button></div> : null}
          {sourceReady && sourceState?.qualityNotice ? <p role="status" className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">{sourceState.qualityNotice}</p> : null}
          {loadingSources ? <p className="text-sm font-semibold text-slate-500">Checking QC, finishing, packaging, reservations, and previously shipped quantities...</p> : null}
          {sourceReady&&!sources.length?<p className="text-sm text-slate-500">This order has no dispatch-ready material yet. Complete its stock or production handoffs, then refresh sources.</p>:null}
          {sourceReady&&sources.length?<BundlePaste sources={sources} existingTags={bundles.map((row) => row.bundle_number)} disabled={locked} onAdd={appendBundles} />:null}
          <div className="rounded-2xl border border-slate-200 [&_input]:scroll-mb-80" onFocus={selectNumberOnFocus}>
          <LineHeader className={`gap-2 rounded-t-2xl ${bundleGrid}`} columns={["#", "Scan / Bundle ID", "Exact material source", "Pieces", "Metres", "Gross kg", "Tare kg", ""]} />
          {bundles.map((bundle, index) => {
            const selectedSource = sources.find((source) => source.id === bundle.source_line_id);
            const net = measuredBundles[index] ? measureDispatchBundle(measuredBundles[index]).net_weight_kg : null;
            return <div key={bundle.key} data-bundle-line={index} className="border-b border-slate-200 p-3 last:border-b-0 xl:py-2"><div className={`grid grid-cols-2 items-end gap-2 sm:grid-cols-4 ${bundleGrid}`}>
              <p className="col-span-2 text-sm font-bold text-slate-700 sm:col-span-4 xl:col-span-1 xl:self-center"><span className="xl:sr-only">Bundle </span>{index + 1}</p>
              <label className="block min-w-0 space-y-1.5 xl:space-y-0 col-span-2 xl:col-span-1"><span className="form-label xl:sr-only">Scan / Bundle ID *</span><input className="form-input font-mono font-bold uppercase" {...nav(index, "bundle_number")} value={bundle.bundle_number} onChange={(event) => updateBundle(bundle.key, "bundle_number", event.target.value.toUpperCase())} /></label>
              <label className="block min-w-0 space-y-1.5 xl:space-y-0 col-span-2 xl:col-span-1"><span className="form-label xl:sr-only">Exact material source *</span><SearchableSelect compact value={bundle.source_line_id} options={sourceOptions} disabled={!sourceReady || !sources.length || locked} onChange={(value) => updateBundle(bundle.key, "source_line_id", value)} placeholder="Select production job or stock batch" recentKey={false} scanAccept={["inventory_batch", "production_job"]} /></label>
              <label className="block min-w-0 space-y-1.5 xl:space-y-0"><span className="form-label xl:sr-only">Actual pieces *</span><input className="form-input" type="number" min="1" step="1" {...nav(index, "number_of_pieces")} value={bundle.number_of_pieces} onChange={(event) => updateBundle(bundle.key, "number_of_pieces", event.target.value)} /></label>
              <label className="block min-w-0 space-y-1.5 xl:space-y-0"><span className="form-label xl:sr-only">Actual metres *</span><input className="form-input" type="number" min="0.001" step="0.001" {...nav(index, "net_length_m")} value={bundle.net_length_m} onChange={(event) => updateBundle(bundle.key, "net_length_m", event.target.value)} /></label>
              <label className="block min-w-0 space-y-1.5 xl:space-y-0"><span className="form-label xl:sr-only">Gross kg *</span><input className="form-input" type="number" min="0" step="0.001" {...nav(index, "gross_weight_kg")} value={bundle.gross_weight_kg} onChange={(event) => updateBundle(bundle.key, "gross_weight_kg", event.target.value)} /></label>
              <label className="block min-w-0 space-y-1.5 xl:space-y-0"><span className="form-label xl:sr-only">Tare kg *</span><input className="form-input" type="number" min="0" step="0.001" {...nav(index, "tare_weight_kg")} value={bundle.tare_weight_kg} onChange={(event) => updateBundle(bundle.key, "tare_weight_kg", event.target.value)} /></label>
              <div className="col-span-2 flex justify-end sm:col-span-4 xl:col-span-1"><button type="button" className="rounded-xl p-2 text-slate-700 hover:bg-slate-100" disabled={!sourceReady} onClick={() => duplicateBundle(bundle.key)} aria-label={`Duplicate bundle ${index + 1} (tag and gross weight are cleared)`}><Copy className="h-4 w-4" /></button>{bundles.length > 1 ? <button type="button" className="rounded-xl p-2 text-red-600 hover:bg-red-50" onClick={() => setBundles((current) => current.filter((row) => row.key !== bundle.key))} aria-label={`Remove bundle ${index + 1}`}><Trash2 className="h-4 w-4" /></button> : null}</div>
            </div>
            <p className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-600 xl:pl-9"><span><span>Measured net</span> <b className="text-slate-950">{formatWeight(net)}</b></span>{selectedSource ? <><span>Stock batch: {selectedSource.stockBatchLabel ?? "Production output"}</span><span>Remaining recorded stock: {formatWeight(selectedSource.availableWeightKg)} | {selectedSource.availablePieces} pcs | {formatFixedDecimal(selectedSource.availableLengthM, 3)} m</span></> : <span>Select a source to see its remaining stock.</span>}</p>
            </div>;
          })}
          </div>
          <div className="grid gap-3 rounded-2xl bg-slate-950 p-4 text-white sm:grid-cols-4"><Metric label="Bundles" value={String(bundles.length)} /><Metric label="Pieces" value={totals?.pieces.toLocaleString("en-IN") ?? "-"} /><Metric label="Gross" value={formatWeight(totals?.gross)} /><Metric label="Tare / Net" value={totals ? `${formatWeight(totals.tare)} / ${formatWeight(totals.net)}` : "-"} /></div>
        </CardContent>
      </Card>

      <Card><CardContent><label className="block space-y-1.5"><span className="form-label">Loading remarks</span><textarea className="form-input min-h-24" value={remarks} onChange={(event) => setRemarks(event.target.value)} /></label>
        {manifestError&&sources.length?<p className="mt-4 text-sm text-slate-600">{manifestError}</p>:null}
        {submitError?<div role="alert" className="mt-4 rounded-2xl border border-red-200 bg-red-50 p-4 text-sm text-red-800"><p>{submitError}</p>{confirmationUnknown?<Link href="/dispatches/database" className="mt-2 inline-block font-semibold underline">Check dispatch records</Link>:null}</div>:null}
        {savedId&&held?<div role="status" className="mt-4 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900"><p>{FINANCE_HELD_MESSAGE}</p><Link href={`/dispatches/clearance/${savedId}`} className="mt-2 inline-block font-semibold underline">Open finance clearance</Link></div>:null}
        {savedId?<Link href={`/dispatches/${savedId}`} className="mt-4 inline-block text-sm font-semibold underline">View recorded dispatch</Link>:null}
        <div className="mt-5 flex justify-end"><Button type="button" disabled={!canSubmit} onClick={() => void prepareReview()}>{reviewing ? "Rechecking the load..." : "Review dispatch"}</Button></div></CardContent></Card>
      </fieldset>
      {review ? <ReviewDialog title="Review physical dispatch" busy={pending} onClose={() => setReview(null)}>
        <div className="space-y-4 text-sm">
          <p className="break-words font-bold">{review.orderBalance.orderLabel}</p>
          <p>{dispatchDate} / {vehicleNumber || "Vehicle not recorded"} / {transporterName || "Transporter not recorded"}</p>
          <p className="rounded-xl bg-amber-50 p-3 text-amber-950">Approval locks this manifest for loading. The gate rechecks the material and posts stock when the scanned load and weighbridge result clear.</p>
          <div className="grid grid-cols-2 gap-3 rounded-xl bg-neutral-950 p-4 text-white sm:grid-cols-3">
            <Metric label="Bundles / pieces" value={`${review.manifest.bundles.length} / ${review.manifest.totals.pieces}`} />
            <Metric label="Actual length" value={`${formatFixedDecimal(review.manifest.totals.metres, 3)} m`} />
            <Metric label="Gross / tare" value={`${formatFixedDecimal(review.manifest.totals.gross, 3)} / ${formatFixedDecimal(review.manifest.totals.tare, 3)} kg`} />
            <Metric label="Measured net" value={formatWeight(review.manifest.totals.net)} />
          </div>
          <OrderBalanceSummary balance={review.orderBalance} load={review.manifest.totals} />
          <section aria-label="Reviewed physical bundles" className="space-y-2">
            {review.manifest.bundles.map((bundle) => <div key={bundle.bundle_number} className="rounded-xl border p-3">
              <p className="break-words font-bold">{bundle.bundle_number}</p>
              <p>{bundle.number_of_pieces} pcs / {formatFixedDecimal(bundle.net_length_m, 3)} m / {formatWeight(measureDispatchBundle(bundle).net_weight_kg)}</p>
              <p className="mt-1 break-words text-xs text-neutral-600">{sources.find((source) => source.id === bundle.source_line_id)?.profileLabel} / {sources.find((source) => source.id === bundle.source_line_id)?.sourceLabel}</p>
            </div>)}
          </section>
          <section aria-label="Source balances after proposed load">
            <h3 className="font-bold">Remaining from these sources after this load</h3>
            {review.manifest.balances.map((balance) => <p key={balance.id} className="mt-2 break-words">{balance.label}: {formatWeight(balance.kg)} / {balance.pieces} pcs / {formatFixedDecimal(balance.metres, 3)} m</p>)}
          </section>
          {submitError ? <p role="alert" className="rounded-xl bg-red-50 p-3 text-red-800">{submitError}</p> : null}
          <Button type="button" disabled={pending} onClick={() => submit()}>{pending ? "Approving manifest..." : "Approve manifest and open loading"}</Button>
        </div>
      </ReviewDialog> : null}
    </div>
  );
}

function OrderBalanceSummary({ balance, load }: { balance: DispatchOrderBalance; load: { pieces: number; metres: number } }) {
  const remaining = projectOrderRemainder(balance, load);
  return <section aria-label="Order balance after proposed load" className="rounded-xl border p-3">
    <h3 className="font-bold">Remaining order quantity after this load</h3>
    <p className="mt-2">{remaining.pieces} pcs / {formatFixedDecimal(remaining.metres, 3)} m</p>
    <p className="mt-1 text-xs text-neutral-600">Ordered: {balance.ordered.pieces} pcs / {formatFixedDecimal(balance.ordered.metres, 3)} m. Previously dispatched: {balance.shipped.pieces} pcs / {formatFixedDecimal(balance.shipped.metres, 3)} m.</p>
    <p className="mt-1 text-xs text-neutral-600">Total across order lines, based on recorded physical dispatches. This does not confirm each profile or finish is fulfilled.</p>
    {remaining.pieces < 0 || remaining.metres < 0 ? <p role="alert" className="mt-2 font-semibold text-red-800">This load exceeds the recorded order quantity. Check the order, bundles, and customer instructions before confirming.</p> : null}
  </section>;
}

function Metric({ label, value }: { label: string; value: string }) {
  return <div><p className="text-xs font-black uppercase tracking-wider text-slate-500">{label}</p><p className="mt-1 text-lg font-black">{value}</p></div>;
}
