import {
  DISCORD_AUTHORIZE_URL,
  DISCORD_TOKEN_URL,
  DISCORD_USER_ME_URL,
  isValidDiscordIssuer
} from "../crypto/pkce.js";

export interface DiscordUserIdentity {
  id: string;
  username: string;
  globalName: string | null;
}

export interface DiscordOAuthClient {
  buildAuthorizeUrl(params: { state: string; codeChallenge: string }): string;
  exchangeCodeAndFetchUser(params: {
    code: string;
    codeVerifier: string;
    iss: unknown;
  }): Promise<DiscordUserIdentity>;
}

/** Official Discord OAuth2 PKCE S256 client with RFC 9207 issuer verification and identify-only scope. */
export class FetchDiscordOAuthClient implements DiscordOAuthClient {
  constructor(
    private readonly clientId: string,
    private readonly redirectUri: string,
    private readonly clientSecret?: string,
    private readonly fetchFn: typeof fetch = fetch
  ) {}

  buildAuthorizeUrl(params: { state: string; codeChallenge: string }): string {
    const url = new URL(DISCORD_AUTHORIZE_URL);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("client_id", this.clientId);
    url.searchParams.set("redirect_uri", this.redirectUri);
    url.searchParams.set("scope", "identify");
    url.searchParams.set("state", params.state);
    url.searchParams.set("code_challenge", params.codeChallenge);
    url.searchParams.set("code_challenge_method", "S256");
    return url.toString();
  }

  async exchangeCodeAndFetchUser(params: {
    code: string;
    codeVerifier: string;
    iss: unknown;
  }): Promise<DiscordUserIdentity> {
    if (!isValidDiscordIssuer(params.iss)) {
      throw new Error("Invalid OAuth2 issuer parameter");
    }

    const body = new URLSearchParams({
      grant_type: "authorization_code",
      code: params.code,
      redirect_uri: this.redirectUri,
      client_id: this.clientId,
      code_verifier: params.codeVerifier
    });

    if (this.clientSecret && this.clientSecret.trim().length > 0) {
      body.set("client_secret", this.clientSecret);
    }

    const tokenResponse = await this.fetchFn(DISCORD_TOKEN_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded"
      },
      body: body.toString()
    });

    if (!tokenResponse.ok) {
      throw new Error(`Discord token exchange failed with status ${tokenResponse.status}`);
    }

    const tokenJson = (await tokenResponse.json()) as { access_token?: string; scope?: string };
    if (!tokenJson.access_token) {
      throw new Error("Discord token response missing access_token");
    }

    // Use token immediately to fetch identity, then let it go out of scope without persisting.
    const userResponse = await this.fetchFn(DISCORD_USER_ME_URL, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${tokenJson.access_token}`
      }
    });

    if (!userResponse.ok) {
      throw new Error(`Discord /users/@me failed with status ${userResponse.status}`);
    }

    const userJson = (await userResponse.json()) as {
      id?: string;
      username?: string;
      global_name?: string | null;
    };

    if (!userJson.id || !userJson.username) {
      throw new Error("Discord user response missing id or username");
    }

    return {
      id: userJson.id,
      username: userJson.username,
      globalName: userJson.global_name ?? null
    };
  }
}
