import type { Metadata } from "next";
import { Suspense } from "react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ActionForm, SubmitButton } from "@/components/admin/action-form";
import { AdminLoadError } from "@/components/admin/load-error";
import { ParticipantPhoto } from "@/components/candidates/participant-photo";
import { LoadingBlock, Notice } from "@/components/site/notices";
import { PageContainer, PageTitle } from "@/components/site/page-container";
import { updateParticipantAction } from "@/app/admin/actions";
import { requireAdminPage } from "@/lib/server/admin-auth";
import { loadDashboard } from "@/lib/server/admin-data";
import { getPublicEvent } from "@/lib/server/public-data";

export const metadata: Metadata = { title: "Participants" };

export default function ParticipantsPage() {
  return (
    <PageContainer wide>
      <PageTitle description="Rename participants and add optional photos (JPEG, PNG or WebP, max 2 MB). Locked once voting opens.">
        Participants
      </PageTitle>
      <Suspense fallback={<LoadingBlock />}>
        <Participants />
      </Suspense>
    </PageContainer>
  );
}

async function Participants() {
  const admin = await requireAdminPage();
  let dashboard;
  let data;
  try {
    dashboard = await loadDashboard(admin);
    data = await getPublicEvent(dashboard.event.slug);
  } catch (error) {
    return <AdminLoadError error={error} />;
  }
  if (!data) return <Notice title="Event not found" />;
  const locked = dashboard.event.status !== "DRAFT";

  return (
    <div className="space-y-6">
      {locked ? (
        <Notice title="Participants are locked">Voting has opened, so participant names and photos can no longer change.</Notice>
      ) : null}
      <div className="grid gap-4 lg:grid-cols-2">
        {data.categories.map((category) => (
          <Card key={category.id}>
            <CardHeader>
              <CardTitle>{category.name}</CardTitle>
              <CardDescription>Category code {category.code}</CardDescription>
            </CardHeader>
            <CardContent className="space-y-6">
              {category.participants.map((p) => (
                <div key={p.id} className="flex gap-4 border-t pt-4 first:border-t-0 first:pt-0">
                  <ParticipantPhoto name={p.displayName} url={p.photoUrl} size={72} />
                  {locked ? (
                    <div>
                      <p className="font-medium">{p.displayName}</p>
                      <p className="text-xs text-muted-foreground">{p.code}</p>
                    </div>
                  ) : (
                    <ActionForm action={updateParticipantAction} className="flex-1">
                      <input type="hidden" name="eventId" value={dashboard.event.id} />
                      <input type="hidden" name="participantId" value={p.id} />
                      <div className="space-y-1">
                        <Label htmlFor={`name-${p.id}`}>
                          {p.code} display name
                        </Label>
                        <Input id={`name-${p.id}`} name="displayName" defaultValue={p.displayName} maxLength={100} required />
                      </div>
                      <div className="space-y-1">
                        <Label htmlFor={`photo-${p.id}`}>Photo</Label>
                        <Input id={`photo-${p.id}`} name="photo" type="file" accept="image/jpeg,image/png,image/webp" />
                      </div>
                      {p.photoPath ? (
                        <label className="flex items-center gap-2 text-sm">
                          <input type="checkbox" name="removePhoto" className="size-4" /> Remove current photo
                        </label>
                      ) : null}
                      <SubmitButton size="sm" pendingLabel="Saving...">
                        Save
                      </SubmitButton>
                    </ActionForm>
                  )}
                </div>
              ))}
            </CardContent>
          </Card>
        ))}
      </div>
    </div>
  );
}
