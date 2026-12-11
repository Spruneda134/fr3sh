export function isSameOrigin(request: Request) {
  const origin = request.headers.get("origin");
  if (!origin) {
    return false;
  }

  try {
    const originUrl = new URL(origin);
    const requestUrl = new URL(request.url);
    const requestHost = request.headers.get("host");
    return (
      Boolean(requestHost) &&
      originUrl.host.toLowerCase() === requestHost?.toLowerCase() &&
      originUrl.protocol === requestUrl.protocol
    );
  } catch (error) {
    if (error instanceof TypeError) {
      return false;
    }
    throw error;
  }
}
