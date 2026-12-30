// Only an explicit pre-submission refusal permits another attempt.
export function offline(message) {
  return Object.assign(Error(message), { wakeable: true });
}

export function uncertain(message) {
  return Object.assign(Error(message + ' Delivery uncertain. Check the conversation before retrying.'),
    { uncertain: true });
}

export async function deliver({ name, send, wake }) {
  let result;
  let woke = false;
  try {
    try { result = await send(); }
    catch (error) {
      if (error.uncertain || !error.wakeable || !wake) throw error;
      const ready = await wake();
      woke = true;
      result = await send(ready);
    }
  } catch (error) {
    if (error.uncertain) throw error;
    throw Error(name + ' channel: message not sent. ' + error.message);
  }

  // An accepted submission is final. A failed resume permits only a wake-up.
  if (!result.needsWake) return result;
  const { needsWake, ...accepted } = result;
  try {
    if (!woke) await wake();
    return { ...accepted, wake: 'requested' };
  } catch {
    return { ...accepted, wake: 'failed',
      warning: 'Message queued. Open the chat to process pending messages. Do not resend.' };
  }
}
