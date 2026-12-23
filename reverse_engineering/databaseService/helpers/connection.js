const fs = require('fs');
const sql = require('mssql');
const { UsernamePasswordCredential } = require('@azure/identity');
const { hckFetchAzureCoreHttpClient } = require('@hackolade/fetch');
const { getMfaAccessToken } = require('../../helpers/mfaAccessToken');
const { getEntraOAuthConfig, resolveAuthorizeTenant } = require('../../helpers/entraOAuthConfig');

const QUERY_REQUEST_TIMEOUT = 60000;

async function getConnectionClient({ connectionInfo, logger, app }) {
	const userName = getUserName({ connectionInfo });
	const tenantId = resolveAuthorizeTenant({ connectionInfo });
	const sslOptions = getSslConfig({ connectionInfo });
	const timeout = Number(connectionInfo.queryRequestTimeout) || QUERY_REQUEST_TIMEOUT;

	switch (connectionInfo.authMethod) {
		case 'Username / Password':
			return await connectWithBasicAuth({ connectionInfo, userName, sslOptions, timeout });
		case 'Username / Password (Windows)':
			return await connectWithWindowsAuth({ connectionInfo, userName, sslOptions, timeout });
		case 'Azure Active Directory (MFA)':
			return await connectWithAzureMFA({ connectionInfo, sslOptions, logger, app });
		case 'Azure Active Directory (Username / Password)':
			return await connectWithAzurePassword({
				connectionInfo,
				userName,
				sslOptions,
				timeout,
				tenantId,
				clientId: (await getEntraOAuthConfig({ app })).productionClientId,
			});
		default:
			return await sql.connect(connectionInfo.connectionString);
	}
}

function getBaseConnectionConfig({ connectionInfo, timeout }) {
	return {
		server: connectionInfo.host,
		port: parseInt(connectionInfo.port, 10),
		database: connectionInfo.databaseName,
		connectTimeout: timeout,
		requestTimeout: timeout,
	};
}

async function connectWithBasicAuth({ connectionInfo, userName, sslOptions, timeout }) {
	const encrypt = connectionInfo.encryptConnection === undefined ? true : Boolean(connectionInfo.encryptConnection);

	return await sql.connect({
		...getBaseConnectionConfig({ connectionInfo, timeout }),
		user: userName,
		password: connectionInfo.userPassword,
		options: {
			enableArithAbort: true,
			encrypt,
			...sslOptions,
		},
	});
}

async function connectWithWindowsAuth({ connectionInfo, userName, sslOptions, timeout }) {
	const encrypt =
		connectionInfo.encryptWindowsConnection === undefined
			? false
			: Boolean(connectionInfo.encryptWindowsConnection);

	return await sql.connect({
		...getBaseConnectionConfig({ connectionInfo, timeout }),
		user: userName,
		password: connectionInfo.userPassword,
		domain: connectionInfo.userDomain,
		options: {
			...sslOptions,
			encrypt,
			enableArithAbort: true,
		},
	});
}

async function connectWithAzureMFA({ connectionInfo, sslOptions, logger, app }) {
	const token = await getMfaAccessToken({ app, connectionInfo, logger });

	return await sql.connect({
		...getBaseConnectionConfig({ connectionInfo, timeout: QUERY_REQUEST_TIMEOUT }),
		options: {
			...sslOptions,
			encrypt: true,
			enableArithAbort: true,
		},
		authentication: {
			type: 'azure-active-directory-access-token',
			options: {
				token,
			},
		},
	});
}

async function connectWithAzurePassword({ connectionInfo, userName, sslOptions, timeout, tenantId, clientId }) {
	return await sql.connect({
		...getBaseConnectionConfig({ connectionInfo, timeout }),
		user: userName,
		password: connectionInfo.userPassword,
		options: {
			...sslOptions,
			encrypt: true,
			enableArithAbort: true,
		},
		authentication: {
			// The driver's 'azure-active-directory-password' type doesn't accept an HTTP client
			type: 'token-credential',
			options: {
				credential: new UsernamePasswordCredential(
					tenantId,
					clientId,
					connectionInfo.userName,
					connectionInfo.userPassword,
					{ httpClient: hckFetchAzureCoreHttpClient() },
				),
			},
		},
	});
}

function getSslConfig({ connectionInfo }) {
	if (connectionInfo.sslType === 'SYSTEMCA') {
		return {};
	}

	if (connectionInfo.sslType === 'TRUST_ALL_CERTIFICATES') {
		return {
			trustServerCertificate: true,
		};
	}

	if (connectionInfo.sslType === 'TRUST_CUSTOM_CA_SIGNED_CERTIFICATES') {
		return {
			cryptoCredentialsDetails: {
				ca: fs.readFileSync(connectionInfo.certAuthority),
			},
		};
	}

	if (connectionInfo.sslType === 'TRUST_SERVER_CLIENT_CERTIFICATES') {
		return {
			cryptoCredentialsDetails: {
				ca: fs.readFileSync(connectionInfo.certAuthority),
				cert: connectionInfo.clientCert && fs.readFileSync(connectionInfo.clientCert),
				key: connectionInfo.clientPrivateKey && fs.readFileSync(connectionInfo.clientPrivateKey),
				passphrase: connectionInfo.passphrase,
			},
		};
	}

	return {};
}

function getUserName({ connectionInfo }) {
	const hostName = getHostName(connectionInfo.host);
	return isEmail(connectionInfo.userName) && hostName
		? `${connectionInfo.userName}@${hostName}`
		: connectionInfo.userName;
}

function getHostName(url) {
	return (url || '').split('.')[0];
}
function isEmail(name) {
	if (!name || name.length > 320) {
		return false;
	}

	return /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/.test(name);
}

module.exports = {
	getConnectionClient,
};
