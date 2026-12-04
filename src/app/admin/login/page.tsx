import type { Metadata } from "next";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { LoginForm } from "@/components/admin/login-form";
import { PageContainer } from "@/components/site/page-container";

export const metadata: Metadata = { title: "Admin sign in" };

export default function AdminLoginPage() {
  return (
    <PageContainer className="max-w-md">
      <Card>
        <CardHeader>
          <CardTitle>Administrator sign in</CardTitle>
          <CardDescription>Only accounts on the administrator allowlist can sign in.</CardDescription>
        </CardHeader>
        <CardContent>
          <LoginForm />
        </CardContent>
      </Card>
    </PageContainer>
  );
}
