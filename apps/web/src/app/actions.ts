"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { getIdentity } from "@/lib/api/identity";

export async function signIn(formData: FormData) {
  const email = String(formData.get("email") ?? "").trim();
  const password = String(formData.get("password") ?? "");
  if (!email || !password) redirect("/login?error=missing_credentials");

  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) redirect("/login?error=invalid_credentials");
  redirect("/");
}

export async function signOut() {
  const supabase = await createSupabaseServerClient();
  await supabase.auth.signOut();
  const cookieStore = await cookies();
  cookieStore.delete("tsrfarm-tenant");
  redirect("/login");
}

export async function selectTenant(formData: FormData) {
  const requestedTenantId = String(formData.get("tenantId") ?? "");
  const identity = await getIdentity();
  const membership = identity?.memberships.find(item => item.tenantId === requestedTenantId);
  if (!membership) redirect("/?error=invalid_tenant");

  const cookieStore = await cookies();
  cookieStore.set("tsrfarm-tenant", membership.tenantId, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: 60 * 60 * 24 * 30
  });
  redirect("/");
}