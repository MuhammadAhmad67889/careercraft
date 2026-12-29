import Link from "next/link";
import { redirect } from "next/navigation";
import { DashboardShell } from "@/components/DashboardShell";
import { getPrisma } from "@/lib/prisma";
import { countApplications } from "@/lib/applications";
import { coverLettersUsedThisMonth } from "@/lib/coverLetters";
import { countInterviewSessions, interviewsUsedThisMonth } from "@/lib/interviews";
import {
  analysesUsedThisMonth,
  countJobAnalyses,
  countAtsReports,
} from "@/lib/jobs";
import { linkedinUsedThisMonth } from "@/lib/linkedin";
import { planOf } from "@/lib/plans";
import { getOrCreateProfile, profileCompletion } from "@/lib/profile";
import { countResumes } from "@/lib/resumes";
import { getCurrentUser } from "@/lib/session";

/** Human-readable labels for audit actions shown as recent activity. */
const ACTIVITY_LABELS: Record<string, string> = {
  signup: "Account created",
  login: "Signed in",
  login_failed: "Failed sign-in attempt",
  logout: "Signed out",
  password_reset_requested: "Password reset requested",
  password_reset_completed: "Password reset completed",
};

/** The four stat cards below (Resumes, Job analyses, ATS
 * reports, Applications) are all rendered with real counts from
 * the database — nothing is hardcoded. */

export default async function DashboardPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  const profile = await getOrCreateProfile(user.id);
  if (!profile.onboardingDone) redirect("/onboarding");

  const db = getPrisma();
  const recentActivity = await db.auditLog.findMany({
    orderBy: { createdAt: "desc" },
    take: 5,
    where: { userId: user.id },
  });
  const resumeCount = await countResumes(user.id);
  const analysisCount = await countJobAnalyses(user.id);
  const atsReportCount = await countAtsReports(user.id);
  const applicationCount = await countApplications(user.id);
  const interviewCount = await countInterviewSessions(user.id);
  const plan = planOf(user.plan);
  const analysesUsed = await analysesUsedThisMonth(user.id);
  const lettersUsed = await coverLettersUsedThisMonth(user.id);
  const interviewsUsed = await interviewsUsedThisMonth(user.id);
  const linkedinUsed = await linkedinUsedThisMonth(user.id);

  const displayName = profile.fullName || user.name || user.email;
  const completion = profileCompletion(profile);

  return (
    <DashboardShell email={user.email}>
      <h1 className="text-2xl font-bold">Welcome, {displayName}</h1>
      <p className="mt-1 text-sm text-[var(--color-muted)]">
        {profile.headline || "Your career workspace is ready."}
      </p>

      <section className="card mt-6">
        <div className="flex items-center justify-between">
          <h2 className="font-semibold">Profile completion</h2>
          <span className="font-semibold text-[var(--color-accent)]">{completion}%</span>
        </div>
        <div
          className="mt-3 h-2 overflow-hidden rounded-full bg-[var(--color-line)]"
          role="progressbar"
          aria-valuenow={completion}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <div
            className="h-full bg-[var(--color-accent)]"
            style={{ width: `${completion}%` }}
          />
        </div>
        <p className="mt-3 text-sm text-[var(--color-muted)]">
          {completion === 100
            ? "Your profile is complete. Matching tools will have everything they need."
            : "A fuller profile makes matching and roadmaps more useful."}{" "}
          <Link className="text-[var(--color-accent)]" href="/profile">
            Edit your profile
          </Link>
        </p>
      </section>

      <section className="mt-6 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Link href="/resumes" className="card transition-colors hover:border-[var(--color-accent)]">
          <p className="text-sm text-[var(--color-muted)]">Resumes</p>
          <p className="mt-1 text-3xl font-bold">{resumeCount}</p>
          <p className="mt-2 text-sm text-[var(--color-muted)]">
            {resumeCount === 0
              ? "No resumes yet. Create one or upload a PDF/DOCX to get started."
              : "Open the resume builder to edit, duplicate, or export."}
          </p>
        </Link>
        <Link href="/jobs" className="card transition-colors hover:border-[var(--color-accent)]">
          <p className="text-sm text-[var(--color-muted)]">Job analyses</p>
          <p className="mt-1 text-3xl font-bold">{analysisCount}</p>
          <p className="mt-2 text-sm text-[var(--color-muted)]">
            {analysisCount === 0
              ? "No analyses yet. Save a job description and run a match."
              : "Open job matching to compare resumes against a posting."}
          </p>
        </Link>
        <Link href="/ats" className="card transition-colors hover:border-[var(--color-accent)]">
          <p className="text-sm text-[var(--color-muted)]">ATS reports</p>
          <p className="mt-1 text-3xl font-bold">{atsReportCount}</p>
          <p className="mt-2 text-sm text-[var(--color-muted)]">
            {atsReportCount === 0
              ? "No reports yet. Run an ATS check on a resume."
              : "Open the ATS analyzer to see what to fix first."}
          </p>
        </Link>
        <Link href="/applications" className="card transition-colors hover:border-[var(--color-accent)]">
          <p className="text-sm text-[var(--color-muted)]">Applications</p>
          <p className="mt-1 text-3xl font-bold">{applicationCount}</p>
          <p className="mt-2 text-sm text-[var(--color-muted)]">
            {applicationCount === 0
              ? "No applications tracked yet. Add your first one in the tracker."
              : "Open the tracker to move applications through your pipeline."}
          </p>
        </Link>
      </section>

      <section className="card mt-6">
        <div className="flex items-center justify-between">
          <h2 className="font-semibold">Plan &amp; usage</h2>
          <span className="font-semibold text-[var(--color-accent)]">
            {plan.label} plan
          </span>
        </div>
        <ul className="mt-3 space-y-2 text-sm">
          <li className="flex items-center justify-between gap-4">
            <span>Job-match analyses this month</span>
            <span className="text-[var(--color-muted)]">
              {analysesUsed} of {plan.maxAnalysesPerMonth}
            </span>
          </li>
          <li className="flex items-center justify-between gap-4">
            <span>Cover letters this month</span>
            <span className="text-[var(--color-muted)]">
              {lettersUsed} of {plan.maxCoverLettersPerMonth}
            </span>
          </li>
          <li className="flex items-center justify-between gap-4">
            <span>Mock interviews this month</span>
            <span className="text-[var(--color-muted)]">
              {interviewsUsed} of {plan.maxInterviewsPerMonth}
            </span>
          </li>
          <li className="flex items-center justify-between gap-4">
            <span>LinkedIn analyses this month</span>
            <span className="text-[var(--color-muted)]">
              {linkedinUsed} of {plan.maxLinkedInAnalysesPerMonth}
            </span>
          </li>
        </ul>
        <p className="mt-3 text-sm text-[var(--color-muted)]">
          Counts reset each calendar month. Paid plans are planned pricing
          only — not available to buy yet — so every account stays on Free
          and nothing here charges you.
        </p>
      </section>

      <section className="card mt-6">
        <h2 className="font-semibold">Recent activity</h2>
        {recentActivity.length === 0 ? (
          <p className="mt-2 text-sm text-[var(--color-muted)]">Nothing yet.</p>
        ) : (
          <ul className="mt-3 space-y-2 text-sm">
            {recentActivity.map((entry) => (
              <li key={entry.id} className="flex items-center justify-between gap-4">
                <span>{ACTIVITY_LABELS[entry.action] ?? entry.action}</span>
                <span className="text-[var(--color-muted)]">
                  {entry.createdAt.toLocaleString()}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="card mt-6">
        <h2 className="font-semibold">Recommended next steps</h2>
        <ul className="mt-3 list-disc space-y-2 pl-5 text-sm">
          {completion < 100 && (
            <li>
              <Link className="text-[var(--color-accent)]" href="/profile">
                Finish your profile
              </Link>{" "}
              <span className="text-[var(--color-muted)]">
                so later tools can match you accurately.
              </span>
            </li>
          )}
          <li>
            {resumeCount === 0 ? (
              <Link className="text-[var(--color-accent)]" href="/resumes">
                Create your first resume
              </Link>
            ) : analysisCount === 0 ? (
              <Link className="text-[var(--color-accent)]" href="/jobs">
                Save a job description and run your first match
              </Link>
            ) : (
              <Link className="text-[var(--color-accent)]" href="/resumes">
                Keep your resume current
              </Link>
            )}{" "}
            <span className="text-[var(--color-muted)]">
              {resumeCount === 0
                ? "Start from scratch or upload a PDF/DOCX."
                : analysisCount === 0
                  ? "to see where your resume stands."
                  : "Add new experience and projects as they happen."}
            </span>
          </li>
          <li>
            {interviewCount === 0 ? (
              <Link className="text-[var(--color-accent)]" href="/interviews">
                Practise with a mock interview
              </Link>
            ) : (
              <Link className="text-[var(--color-accent)]" href="/interviews">
                Run another mock interview
              </Link>
            )}{" "}
            <span className="text-[var(--color-muted)]">
              {interviewCount === 0
                ? "before a real one: five questions, feedback on each answer."
                : "or build a roadmap for the skills your target role asks for."}
            </span>
          </li>
        </ul>
      </section>
    </DashboardShell>
  );
}
