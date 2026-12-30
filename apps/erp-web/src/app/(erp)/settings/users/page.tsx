import type { Metadata } from "next";
import { UserSettings } from "@/components/settings/user-settings";

export const metadata: Metadata = { title: "Usuarios" };

export default function UsersPage() {
  return <UserSettings />;
}
