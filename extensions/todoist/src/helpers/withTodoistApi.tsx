import { getPreferenceValues, OAuth } from "@raycast/api";
import { OAuthService, withAccessToken } from "@raycast/utils";
import axios, { AxiosInstance } from "axios";

let todoistApi: AxiosInstance | null = null;

const client = new OAuth.PKCEClient({
  redirectMethod: OAuth.RedirectMethod.Web,
  providerName: "Todoist",
  providerIcon: "todoist.png",
  providerId: "todoist",
  description: "Connect your Todoist account",
});

const { token } = getPreferenceValues<Preferences>();

/** Signed in with a personal token from the extension's preferences instead of OAuth. */
export const usesPersonalToken = !!token;

export const todoist = new OAuthService({
  client,
  clientId: "9c06463da9ea494aa21fd881140b9dd4",
  scope: "data:read_write,data:delete,project:delete",
  authorizeUrl: "https://todoist.oauth-proxy.raycast.com/authorize",
  tokenUrl: "https://todoist.oauth-proxy.raycast.com/token",
  personalAccessToken: token || undefined,
  onAuthorize({ token }) {
    setTodoistToken(token);
  },
});

function setTodoistToken(accessToken: string) {
  todoistApi = axios.create({
    baseURL: "https://api.todoist.com/api/v1",
    headers: { authorization: `Bearer ${accessToken}` },
  });
}

export const withTodoistApi = withAccessToken(todoist);

/**
 * For widgets, which may only open the Todoist sign-in from an action. A run Raycast starts on its own passes
 * `interactive: false` and gets `false` when nobody has signed in yet, instead of an error.
 */
export async function authorizeTodoist({ interactive }: { interactive: boolean }) {
  if (token) {
    setTodoistToken(token);
    return true;
  }

  if (!interactive && !(await client.getTokens())?.accessToken) {
    return false;
  }

  setTodoistToken(await todoist.authorize());
  return true;
}

/** Forgets a sign-in Todoist no longer accepts, so the next sign-in starts fresh. */
export async function forgetTodoistToken() {
  await client.removeTokens();
}

export function getTodoistApi() {
  if (!todoistApi) {
    throw new Error("getTodoistApi must be used when authenticated");
  }

  return todoistApi;
}
