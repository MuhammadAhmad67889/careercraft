import { redirect } from "next/navigation";
import { DashboardShell } from "@/components/DashboardShell";
import { OnboardingForm } from "@/components/OnboardingForm";
import { getOrCreateProfile } from "@/lib/profile";
import { getCurrentUser } from "@/lib/session";

export default async function ProfilePage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  const profile = await getOrCreateProfile(user.id);
  if (!profile.onboardingDone) redirect("/onboarding");

  // Pass plain data to the client form (no Date objects).
  const profileData = {
    fullName: profile.fullName,
    country: profile.country,
    city: profile.city,
    headline: profile.headline,
    employmentStatus: profile.employmentStatus,
    currentPosition: profile.currentPosition,
    experienceLevel: profile.experienceLevel,
    yearsExperience: profile.yearsExperience,
    targetPosition: profile.targetPosition,
    preferredIndustries: profile.preferredIndustries,
    preferredCountries: profile.preferredCountries,
    workMode: profile.workMode,
    employmentType: profile.employmentType,
    salaryRange: profile.salaryRange,
    jobCategories: profile.jobCategories,
    technicalSkills: profile.technicalSkills,
    softSkills: profile.softSkills,
    languages: profile.languages,
    certifications: profile.certifications,
    onboardingStep: profile.onboardingStep,
    onboardingDone: profile.onboardingDone,
  };

  return (
    <DashboardShell email={user.email}>
      <h1 className="text-2xl font-bold">Your profile</h1>
      <p className="mt-1 text-sm text-[var(--color-muted)]">
        The details matching, roadmaps, and interviews use. Change
        anything. Saving here never sends you back to onboarding.
      </p>
      <div className="card mt-6">
        <OnboardingForm mode="edit" profile={profileData} />
      </div>
    </DashboardShell>
  );
}
