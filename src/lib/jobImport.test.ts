import { describe, expect, it, vi } from "vitest";
import {
  fetchJobTextFromUrl,
  isPublicIpAddress,
  JobImportError,
  type JobImportDeps,
  type ResolvedAddress,
} from "./jobImport";

/**
 * URL import guard tests. DNS and the page fetch are faked, so
 * nothing here touches the network; what is tested is that the
 * guard refuses private targets before any request is made, and
 * that an ordinary public posting still imports.
 */

const PUBLIC_ADDRESS: ResolvedAddress = {
  address: "93.184.216.34",
  family: 4,
};

const POSTING_HTML = `<html><head><title>Frontend Developer</title></head>
<body><h1>Frontend Developer</h1>
<p>We are hiring a frontend developer to build React and TypeScript
interfaces for our customers. You will work with designers, write
tests, review pull requests, and ship accessible pages every week.
Experience with Next.js and Tailwind CSS is required for this role,
and clear written communication matters to the whole team.</p>
</body></html>`;

function page(
  status: number,
  headers: Record<string, string>,
  body: string | Uint8Array[],
) {
  const chunks =
    typeof body === "string" ? [new TextEncoder().encode(body)] : body;
  return {
    status,
    headers,
    body: (async function* () {
      for (const chunk of chunks) yield chunk;
    })(),
  };
}

function okPage() {
  return page(200, { "content-type": "text/html; charset=utf-8" }, POSTING_HTML);
}

/** Deps where DNS answers one public address and the fetch
 * returns the given pages in order. */
function fakeDeps(pages: ReturnType<typeof page>[]): {
  deps: JobImportDeps;
  fetchPage: ReturnType<typeof vi.fn>;
} {
  let call = 0;
  const fetchPage = vi.fn(async () => pages[Math.min(call++, pages.length - 1)]);
  return {
    deps: {
      lookupHost: async () => [PUBLIC_ADDRESS],
      fetchPage,
    },
    fetchPage,
  };
}

describe("public address check", () => {
  it.each([
    "169.254.169.254", // cloud metadata (link-local)
    "127.0.0.1",
    "10.0.0.5",
    "172.16.0.5",
    "192.168.1.5",
    "100.64.0.5", // carrier-grade NAT
    "0.0.0.0",
    "224.0.0.1", // multicast
    "240.0.0.1", // reserved
    "198.51.100.7", // documentation range
    "::1",
    "fe80::1", // IPv6 link-local
    "fd00::1", // IPv6 unique-local
    "ff02::1", // IPv6 multicast
    "::ffff:127.0.0.1", // IPv4-mapped loopback
    "::ffff:169.254.169.254", // IPv4-mapped metadata
    "2001:db8::1", // IPv6 documentation range
    "not-an-address",
  ])("refuses %s", (address) => {
    expect(isPublicIpAddress(address)).toBe(false);
  });

  it.each(["93.184.216.34", "8.8.8.8", "2606:2800:220:1:248:1893:25c8:1946"])(
    "allows public address %s",
    (address) => {
      expect(isPublicIpAddress(address)).toBe(true);
    },
  );
});

describe("job URL import guard", () => {
  it("imports a normal public posting and pins the checked address", async () => {
    const { deps, fetchPage } = fakeDeps([okPage()]);
    const result = await fetchJobTextFromUrl(
      "https://jobs.example.com/posting/1",
      deps,
    );
    expect(result.title).toBe("Frontend Developer");
    expect(result.text).toContain("React and TypeScript");
    // The fetch receives the exact addresses DNS was checked
    // against, so the connection cannot land somewhere else.
    expect(fetchPage).toHaveBeenCalledWith(
      expect.any(URL),
      [PUBLIC_ADDRESS],
      expect.any(AbortSignal),
    );
  });

  it("imports a public IP literal without a DNS lookup", async () => {
    const { deps, fetchPage } = fakeDeps([okPage()]);
    const lookupHost = vi.fn(async () => [PUBLIC_ADDRESS]);
    const result = await fetchJobTextFromUrl("http://93.184.216.34/job", {
      ...deps,
      lookupHost,
    });
    expect(result.title).toBe("Frontend Developer");
    expect(lookupHost).not.toHaveBeenCalled();
    expect(fetchPage).toHaveBeenCalledWith(
      expect.any(URL),
      [PUBLIC_ADDRESS],
      expect.any(AbortSignal),
    );
  });

  it.each([
    "http://169.254.169.254/latest/meta-data/",
    "http://localhost/admin",
    "http://app.localhost/admin",
    "http://printer.local/admin",
    "http://10.0.0.5/admin",
    "http://192.168.1.5/admin",
    "http://[::1]/admin",
    "http://[fe80::1]/admin",
    "http://[::ffff:127.0.0.1]/admin",
    "http://2130706433/admin", // 127.0.0.1 written as one number
  ])("refuses %s before any request", async (url) => {
    const { deps, fetchPage } = fakeDeps([okPage()]);
    await expect(fetchJobTextFromUrl(url, deps)).rejects.toBeInstanceOf(
      JobImportError,
    );
    expect(fetchPage).not.toHaveBeenCalled();
  });

  it.each([
    "ftp://jobs.example.com/posting",
    "https://user:secret@jobs.example.com/posting",
    "https://jobs.example.com:8443/posting",
    "http://jobs.example.com:8080/posting",
  ])("refuses %s before any request", async (url) => {
    const { deps, fetchPage } = fakeDeps([okPage()]);
    await expect(fetchJobTextFromUrl(url, deps)).rejects.toBeInstanceOf(
      JobImportError,
    );
    expect(fetchPage).not.toHaveBeenCalled();
  });

  it("refuses a hostname that resolves to a private address", async () => {
    const { deps, fetchPage } = fakeDeps([okPage()]);
    await expect(
      fetchJobTextFromUrl("https://sneaky.example.com/job", {
        ...deps,
        lookupHost: async () => [{ address: "10.0.0.5", family: 4 }],
      }),
    ).rejects.toBeInstanceOf(JobImportError);
    expect(fetchPage).not.toHaveBeenCalled();
  });

  it("refuses a hostname with one public and one private answer", async () => {
    const { deps, fetchPage } = fakeDeps([okPage()]);
    await expect(
      fetchJobTextFromUrl("https://sneaky.example.com/job", {
        ...deps,
        lookupHost: async () => [
          PUBLIC_ADDRESS,
          { address: "fd00::1", family: 6 },
        ],
      }),
    ).rejects.toBeInstanceOf(JobImportError);
    expect(fetchPage).not.toHaveBeenCalled();
  });

  it("refuses a redirect to a private address", async () => {
    const { deps, fetchPage } = fakeDeps([
      page(302, { location: "http://169.254.169.254/latest/meta-data/" }, ""),
      okPage(),
    ]);
    await expect(
      fetchJobTextFromUrl("https://jobs.example.com/job", deps),
    ).rejects.toBeInstanceOf(JobImportError);
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });

  it("refuses a redirect to a hostname resolving private", async () => {
    let lookups = 0;
    const { deps, fetchPage } = fakeDeps([
      page(302, { location: "https://sneaky.example.com/job" }, ""),
      okPage(),
    ]);
    await expect(
      fetchJobTextFromUrl("https://jobs.example.com/job", {
        ...deps,
        lookupHost: async () =>
          ++lookups === 1
            ? [PUBLIC_ADDRESS]
            : [{ address: "192.168.1.5", family: 4 }],
      }),
    ).rejects.toBeInstanceOf(JobImportError);
    expect(fetchPage).toHaveBeenCalledTimes(1);
  });

  it("follows a redirect to another public page", async () => {
    const { deps, fetchPage } = fakeDeps([
      page(301, { location: "/posting/1" }, ""),
      okPage(),
    ]);
    const result = await fetchJobTextFromUrl(
      "https://jobs.example.com/old",
      deps,
    );
    expect(result.title).toBe("Frontend Developer");
    expect(fetchPage).toHaveBeenCalledTimes(2);
  });

  it("gives up after too many redirects", async () => {
    const { deps } = fakeDeps([
      page(302, { location: "https://jobs.example.com/loop" }, ""),
    ]);
    await expect(
      fetchJobTextFromUrl("https://jobs.example.com/loop", deps),
    ).rejects.toThrow(/redirects too many times/);
  });

  it("stops reading a body larger than the cap", async () => {
    const chunk = new Uint8Array(200_000).fill(97);
    const { deps } = fakeDeps([
      page(
        200,
        { "content-type": "text/html" },
        [chunk, chunk, chunk, chunk, chunk, chunk],
      ),
    ]);
    await expect(
      fetchJobTextFromUrl("https://jobs.example.com/job", deps),
    ).rejects.toThrow(/too large/);
  });

  it("refuses a page that declares a body larger than the cap", async () => {
    const { deps } = fakeDeps([
      page(
        200,
        { "content-type": "text/html", "content-length": "5000000" },
        POSTING_HTML,
      ),
    ]);
    await expect(
      fetchJobTextFromUrl("https://jobs.example.com/job", deps),
    ).rejects.toThrow(/too large/);
  });

  it("refuses a non-page content type", async () => {
    const { deps } = fakeDeps([
      page(200, { "content-type": "application/pdf" }, POSTING_HTML),
    ]);
    await expect(
      fetchJobTextFromUrl("https://jobs.example.com/job.pdf", deps),
    ).rejects.toThrow(/not a readable web page/);
  });

  it("times out on a body that stalls", async () => {
    const stalled = {
      status: 200,
      headers: { "content-type": "text/html" },
      body: (async function* () {
        yield new TextEncoder().encode("<html><body>slow");
        await new Promise((resolve) => setTimeout(resolve, 500));
        yield new TextEncoder().encode("</body></html>");
      })(),
    };
    await expect(
      fetchJobTextFromUrl("https://jobs.example.com/job", {
        lookupHost: async () => [PUBLIC_ADDRESS],
        fetchPage: async () => stalled,
        timeoutMs: 50,
      }),
    ).rejects.toThrow(/too long/);
  });

  it("reports an error status plainly", async () => {
    const { deps } = fakeDeps([page(404, { "content-type": "text/html" }, "")]);
    await expect(
      fetchJobTextFromUrl("https://jobs.example.com/gone", deps),
    ).rejects.toThrow(/error \(404\)/);
  });
});
