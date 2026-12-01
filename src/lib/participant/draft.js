const DRAFT_KEY = "zin26.register.draft";
/** Storage throws outright in some privacy modes, so every access is guarded. */
export const saveRegistrationDraft = (details) => {
	try {
		sessionStorage.setItem(DRAFT_KEY, JSON.stringify(details));
	} catch {}
};
export const readRegistrationDraft = () => {
	try {
		const raw = sessionStorage.getItem(DRAFT_KEY);
		if (!raw) return null;
		const parsed = JSON.parse(raw);
		// Anything but an object here means the key was written by something else.
		return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
	} catch {
		return null;
	}
};
export const clearRegistrationDraft = () => {
	try {
		sessionStorage.removeItem(DRAFT_KEY);
	} catch {}
};
