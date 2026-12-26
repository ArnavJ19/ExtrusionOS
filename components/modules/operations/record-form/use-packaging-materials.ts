import { useEffect, useState } from "react";
import { toast } from "sonner";
import type { createClient } from "@/lib/supabase/browser";
import { getErrorMessage } from "@/lib/utils/errors";

/** Packing materials in stock, and the quantities chosen for this packing job. */
export function usePackagingMaterials({ enabled, supabase, companyId, recordId }: {
  enabled: boolean; supabase: ReturnType<typeof createClient>; companyId: string; recordId?: string;
}) {
  const [availablePackagingMaterials, setAvailablePackagingMaterials] = useState<any[]>([]);
  const [selectedPackagingMaterials, setSelectedPackagingMaterials] = useState<{ id: string, material_id: string, quantity_required: number }[]>([]);
  const [materialsLoading, setMaterialsLoading] = useState(false);
  const [materialsLoadError, setMaterialsLoadError] = useState<string | null>(null);

  async function loadPackagingMaterials() {
    setMaterialsLoading(true);
    setMaterialsLoadError(null);
    try {
      const { data, error } = await supabase
        .from("packaging_materials")
        .select("id, material_code, material_name, current_stock, unit")
        .eq("company_id", companyId)
        .eq("is_active", true)
        .order("material_name", { ascending: true });
      if (error) throw error;
      setAvailablePackagingMaterials(data ?? []);
      
      if (recordId) {
        const { data: jobMaterials, error: jmError } = await supabase
          .from("packaging_job_materials")
          .select("id, material_id, quantity_required")
          .eq("company_id", companyId)
          .eq("job_id", recordId);
        if (jmError) throw jmError;
        setSelectedPackagingMaterials(jobMaterials ?? []);
      } else {
        setSelectedPackagingMaterials([]);
      }
    } catch (err) {
      const message = getErrorMessage(err, "Could not load packaging materials");
      setAvailablePackagingMaterials([]);
      setMaterialsLoadError(message);
      toast.error(message);
    } finally {
      setMaterialsLoading(false);
    }
  }

  useEffect(() => { if (enabled) void loadPackagingMaterials(); }, [enabled, recordId]);
  return { available: availablePackagingMaterials, selected: selectedPackagingMaterials, select: setSelectedPackagingMaterials,
    loading: materialsLoading, error: materialsLoadError, reload: () => void loadPackagingMaterials() };
}
