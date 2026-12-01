class RegisterNavigationService {
	handler = null;
	setNavigator(handler) {
		this.handler = handler;
	}
	trigger(targetPath = "/register") {
		if (this.handler) {
			this.handler(targetPath);
		} else {
			window.location.assign(targetPath);
		}
	}
}
export const registerNav = new RegisterNavigationService();
