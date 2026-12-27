const OWNER_PATTERN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const REPOSITORY_PATTERN = /^[A-Za-z0-9._-]+$/;
const BRANCH_PATTERN = /^[A-Za-z0-9._/-]+$/;

export function sameDestination(left, right) {
  return Boolean(
    left
    && right
    && typeof left.owner === "string"
    && typeof left.repository === "string"
    && typeof left.branch === "string"
    && typeof right.owner === "string"
    && typeof right.repository === "string"
    && typeof right.branch === "string"
  )
    && left.owner.toLowerCase() === right.owner.toLowerCase()
    && left.repository.toLowerCase() === right.repository.toLowerCase()
    && left.branch === right.branch;
}

export function validateGitHubConfiguration(input, { requireToken = true } = {}) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { valid: false, error: "Enter a repository owner, name, and target branch." };
  }

  const owner = typeof input.owner === "string" ? input.owner.trim() : "";
  const repository = typeof input.repository === "string" ? input.repository.trim() : "";
  const branch = typeof input.branch === "string" ? input.branch.trim() : "";
  const token = typeof input.token === "string" ? input.token.trim() : "";

  if (!OWNER_PATTERN.test(owner)) {
    return { valid: false, error: "Repository owner must be a valid GitHub account or organization name." };
  }
  if (!REPOSITORY_PATTERN.test(repository) || repository === "." || repository === "..") {
    return { valid: false, error: "Repository name contains unsupported characters." };
  }
  if (
    !BRANCH_PATTERN.test(branch)
    || branch.startsWith("/")
    || branch.endsWith("/")
    || branch.includes("//")
    || branch.includes("..")
    || branch.includes("@{")
    || branch.split("/").some((part) => part.startsWith(".") || part.endsWith(".lock"))
  ) {
    return { valid: false, error: "Enter a valid target branch name." };
  }
  if (requireToken && !token) {
    return { valid: false, error: "Enter a fine-grained personal access token." };
  }
  if (token && (token.length < 20 || token.length > 512 || /\s/.test(token))) {
    return { valid: false, error: "The token format looks invalid; check that it has no spaces." };
  }
  if (input.includeSourceCode !== undefined && typeof input.includeSourceCode !== "boolean") {
    return { valid: false, error: "Source-code inclusion must be enabled or disabled." };
  }

  return {
    valid: true,
    configuration: {
      owner,
      repository,
      branch,
      token,
      includeSourceCode: input.includeSourceCode === true
    }
  };
}

export function publicGitHubConfiguration(configuration) {
  if (!configuration) {
    return { configured: false };
  }
  return {
    configured: true,
    owner: configuration.owner,
    repository: configuration.repository,
    branch: configuration.branch,
    includeSourceCode: configuration.includeSourceCode === true
  };
}

export function destinationFromConfiguration(configuration) {
  return {
    owner: configuration.owner,
    repository: configuration.repository,
    branch: configuration.branch
  };
}
