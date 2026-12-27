const API_ROOT = "https://api.github.com";
const API_VERSION = "2022-11-28";

export class GitHubApiError extends Error {
  constructor(code, message, { status = null, retryAfterMs = null } = {}) {
    super(message);
    this.name = "GitHubApiError";
    this.code = code;
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

function retryAfterFromHeaders(headers, now = Date.now()) {
  const retryAfter = headers.get("Retry-After");
  if (retryAfter) {
    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds)) {
      return Math.max(0, seconds * 1000);
    }
    const date = Date.parse(retryAfter);
    if (Number.isFinite(date)) {
      return Math.max(0, date - now);
    }
  }

  const reset = Number(headers.get("X-RateLimit-Reset"));
  if (Number.isFinite(reset) && reset > 0) {
    return Math.max(0, reset * 1000 - now);
  }
  return null;
}

async function responseJson(response) {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

function apiError(response, body, now) {
  const retryAfterMs = retryAfterFromHeaders(response.headers, now);
  const bodyMessage = typeof body?.message === "string" ? body.message.toLowerCase() : "";

  if (response.status === 401) {
    return new GitHubApiError("authorization", "GitHub rejected the token. Check its validity and repository access.", {
      status: response.status
    });
  }
  if (response.status === 403 && (retryAfterMs !== null || bodyMessage.includes("rate limit"))) {
    return new GitHubApiError("rate_limit", "GitHub rate limit reached. SolveFuse will retry later.", {
      status: response.status,
      retryAfterMs
    });
  }
  if (response.status === 403) {
    return new GitHubApiError("permission", "The token does not have the required repository Contents write permission.", {
      status: response.status
    });
  }
  if (response.status === 404) {
    return new GitHubApiError("repository_configuration", "Repository or branch was not found, or the token cannot access it.", {
      status: response.status
    });
  }
  if (response.status === 409 || response.status === 422) {
    return new GitHubApiError("file_conflict", "GitHub rejected this file write. Check the target branch and repository contents.", {
      status: response.status
    });
  }
  if (response.status === 429) {
    return new GitHubApiError("rate_limit", "GitHub rate limit reached. SolveFuse will retry later.", {
      status: response.status,
      retryAfterMs
    });
  }
  if (response.status >= 500) {
    return new GitHubApiError("server_error", "GitHub is temporarily unavailable.", {
      status: response.status,
      retryAfterMs
    });
  }
  return new GitHubApiError("github_request", "GitHub could not complete the request. Check the repository configuration.", {
    status: response.status
  });
}

export function encodeUtf8Base64(value) {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}

export function decodeUtf8Base64(value) {
  const binary = atob(value.replace(/\s/g, ""));
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  return new TextDecoder().decode(bytes);
}

export function createGitHubClient({ fetchImpl = globalThis.fetch, now = Date.now } = {}) {
  if (typeof fetchImpl !== "function") {
    throw new TypeError("A fetch implementation is required.");
  }

  async function request(configuration, path, options = {}) {
    let response;
    try {
      response = await fetchImpl(`${API_ROOT}${path}`, {
        ...options,
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${configuration.token}`,
          "X-GitHub-Api-Version": API_VERSION,
          ...(options.headers || {})
        }
      });
    } catch {
      throw new GitHubApiError("network_error", "Network request to GitHub failed.");
    }

    const body = await responseJson(response);
    if (!response.ok) {
      throw apiError(response, body, now());
    }
    if (body === null) {
      throw new GitHubApiError("server_error", "GitHub returned an unreadable response.", {
        status: response.status
      });
    }
    return body;
  }

  function repositoryPath(configuration) {
    return `/repos/${encodeURIComponent(configuration.owner)}/${encodeURIComponent(configuration.repository)}`;
  }

  async function testConnection(configuration) {
    const repository = await request(configuration, repositoryPath(configuration));
    const repositoryPushPermission = repository?.permissions?.push === true
      ? true
      : repository?.permissions?.push === false
        ? false
        : null;

    let message = "Repository read access verified. GitHub did not report a repository push role.";
    if (repositoryPushPermission === true) {
      message = "Repository read access verified. The account has a reported push role; token write permission is not confirmed until a file sync succeeds.";
    } else if (repositoryPushPermission === false) {
      message = "Repository read access verified, but GitHub reports that the account has no push role.";
    }

    return { ok: true, writeAccess: null, repositoryPushPermission, message };
  }

  async function readFile(configuration, path) {
    const encodedPath = path.split("/").map(encodeURIComponent).join("/");
    const query = `?ref=${encodeURIComponent(configuration.branch)}`;
    try {
      return await request(configuration, `${repositoryPath(configuration)}/contents/${encodedPath}${query}`);
    } catch (error) {
      if (error instanceof GitHubApiError && error.status === 404 && error.code === "repository_configuration") {
        return null;
      }
      throw error;
    }
  }

  async function createFile(configuration, path, content) {
    const encodedPath = path.split("/").map(encodeURIComponent).join("/");
    return request(configuration, `${repositoryPath(configuration)}/contents/${encodedPath}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: "SolveFuse: add accepted submission",
        content: encodeUtf8Base64(content),
        branch: configuration.branch
      })
    });
  }

  return { testConnection, readFile, createFile };
}
