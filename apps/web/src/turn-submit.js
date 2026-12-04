// Sends a message to OEP and, when no readable answer comes back, sends the same message again.
//
// A message carries its own ID. OEP answers a repeated ID with the turn it already has (or refuses it when the content
// differs), so sending the same message twice never makes two turns. That makes it safe to try again quietly when the
// connection was reset or OEP's service is restarting: the owner should not have to press Send a second time, and a
// message must not be lost to a transient failure.

// Waits between the attempts, in milliseconds: about 8.5 s in all, which covers a reset and a short restart.
export const resendDelays = [250, 750, 1500, 3000, 3000];

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * `send` posts the message once and throws. An error with a numeric `status` is an answer of OEP; any other error means
 * no readable answer arrived (a network failure, or a reply that is not OEP's).
 * - No readable answer: the same message is sent again after each of `delays`, then the error is thrown.
 * - `turn-pending` (the previous turn is still being reconciled): sent again every second, up to `pendingAttempts`.
 * - `message-id-unavailable` right after a resend: the first copy may be creating the turn at that moment, so the
 *   message is sent once more and OEP then answers with that turn.
 * - `model-changing` after a resend: the first copy may be applying the conversation's model before it creates the
 *   turn; asked again every half second, up to eight times.
 * Every other answer is thrown as it is. `stopped` ends the attempts when the page is closing.
 */
export async function submitWithResend(send, { wait = pause, stopped = () => false, pendingAttempts = 30, delays = resendDelays } = {}) {
  let pending = 0;
  let resent = 0;
  let raced = false;
  let switching = 0;
  for (;;) {
    try { return await send(); }
    catch (error) {
      if (stopped()) throw error;
      if (typeof error?.status !== 'number') {
        if (resent >= delays.length) throw error;
        await wait(delays[resent++]);
        continue;
      }
      const code = error.detail?.code;
      if (resent && !raced && error.status === 409 && code === 'message-id-unavailable') {
        raced = true;
        await wait(300);
        continue;
      }
      // After a resend, "the model is being changed" can be the first copy itself: it applies the conversation's model
      // before it creates the turn. The message is asked again until that copy is done, a few seconds at most.
      if (resent && error.status === 409 && code === 'model-changing' && switching < 8) {
        switching++;
        await wait(500);
        continue;
      }
      if (error.status !== 409 || code !== 'turn-pending' || ++pending >= pendingAttempts) throw error;
      await wait(1000);
    }
  }
}
