import { DomainError } from "@/core/shared/domain.error";

export class ProviderError extends DomainError {
	constructor(message: string, code = "PROVIDER_ERROR") {
		super(message, code);
	}
}

export class ProviderNotFoundError extends ProviderError {
	constructor(slugOrId: string) {
		super(`Provider '${slugOrId}' not found.`, "PROVIDER_NOT_FOUND");
	}
}

export class ProviderDisabledError extends ProviderError {
	constructor(slug: string) {
		super(`Provider '${slug}' is currently disabled.`, "PROVIDER_DISABLED");
	}
}

export class DuplicateProviderSlugError extends ProviderError {
	constructor(slug: string) {
		super(`Provider with slug '${slug}' already exists.`, "DUPLICATE_PROVIDER_SLUG");
	}
}

export class ProviderCryptoError extends ProviderError {
	constructor(message: string, options?: { cause?: unknown }) {
		super(message, "PROVIDER_CRYPTO_ERROR");
		if (options?.cause) {
			this.cause = options.cause;
		}
	}
}

export class ProviderAuthError extends ProviderError {
	constructor(message = "Provider API authentication failed: invalid or expired API key.") {
		super(message, "PROVIDER_AUTH_ERROR");
	}
}

export class ProviderRateLimitError extends ProviderError {
	constructor(message = "Provider API rate limit exceeded.") {
		super(message, "PROVIDER_RATE_LIMIT_ERROR");
	}
}

export class ProviderServerError extends ProviderError {
	public readonly statusCode?: number | undefined;
	constructor(message = "Provider API server error.", statusCode?: number | undefined) {
		super(message, "PROVIDER_SERVER_ERROR");
		this.statusCode = statusCode;
	}
}

export class ProviderNetworkError extends ProviderError {
	constructor(message = "Provider network error or timeout.", options?: { cause?: unknown }) {
		super(message, "PROVIDER_NETWORK_ERROR");
		if (options?.cause) {
			this.cause = options.cause;
		}
	}
}

export class ProviderBadResponseError extends ProviderError {
	constructor(message = "Provider returned invalid or malformed response.") {
		super(message, "PROVIDER_BAD_RESPONSE_ERROR");
	}
}

export class ProviderProductNotFoundError extends ProviderError {
	constructor(productId: string) {
		super(`Provider product '${productId}' not found.`, "PROVIDER_PRODUCT_NOT_FOUND");
	}
}

export class InvalidResellerMarginError extends ProviderError {
	constructor(message = "Reseller margin percentage must be a valid number between 0 and 999.99.") {
		super(message, "INVALID_RESELLER_MARGIN");
	}
}

export class InvalidDeliveryTemplateError extends ProviderError {
	constructor(message = "Delivery template is invalid or missing required placeholders.") {
		super(message, "INVALID_DELIVERY_TEMPLATE");
	}
}

export class InvalidProviderConfigError extends ProviderError {
	constructor(message: string) {
		super(message, "INVALID_PROVIDER_CONFIG");
	}
}
