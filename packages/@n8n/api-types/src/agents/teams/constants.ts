/**
 * Error code of a Teams setup request that Microsoft refused because the
 * organization never approved one of n8n's permissions. A new sign-in does not
 * ask for it again, so the setup offers the admin consent link instead.
 * It reuses the number of the Entra error it stands for, AADSTS65001.
 */
export const TEAMS_ADMIN_APPROVAL_REQUIRED_ERROR_CODE = 65001;
