export function isValidEmail(email) {
	const re = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
	return re.test(email.trim());
}
export function isValidPhone(phone) {
	const cleaned = phone.replace(/\D/g, "");
	return cleaned.length >= 10 && cleaned.length <= 13;
}
