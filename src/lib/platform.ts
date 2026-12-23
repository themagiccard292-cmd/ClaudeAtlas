/** Windows says "Windows", Linux says "login" - used in a few labels. */
export const IS_LINUX = typeof navigator !== 'undefined' && /Linux/i.test(navigator.userAgent) && !/Android/i.test(navigator.userAgent)
export const IS_STORE = typeof window !== 'undefined' && window.api?.store === true
export const LOGIN_LABEL = IS_LINUX ? 'Start at login' : 'Start with Windows'
export const OS_NAME = IS_LINUX ? 'Linux' : 'Windows'
