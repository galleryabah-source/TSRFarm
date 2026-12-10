import { createSupabaseServerClient } from "@/lib/supabase/server";

export type Membership = {
  id: string;
  tenantId: string;
  tenantName: string;
  tenantSlug: string;
  role: string;
};

export type Identity = {
  user: { id: string; email: string | null; displayName: string | null };
  memberships: Membership[];
  provisioned: boolean;
};

export async function getIdentity(): Promise<Identity | null> {
  const supabase = await createSupabaseServerClient();
  const { data: { session } } = await supabase.auth.getSession();
  if (!session?.access_token) return null;

  const apiUrl = process.env.TSRFARM_API_URL;
  if (!apiUrl) throw new Error("TSRFARM_API_URL is not configured.");

  const response = await fetch(new URL("/api/v1/identity/me", apiUrl), {
    headers: { Authorization: `Bearer ${session.access_token}` },
    cache: "no-store"
  });

  if (response.status === 401) return null;
  if (response.status === 403) {
    return { user: { id: "", email: null, displayName: null }, memberships: [], provisioned: false };
  }
  if (!response.ok) throw new Error(`Identity API failed with HTTP ${response.status}.`);

  const payload = await response.json() as { data: Identity };
  return { ...payload.data, provisioned: true };
}