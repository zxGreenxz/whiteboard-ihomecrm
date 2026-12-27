// Cron Triggers use UTC. 06:45 and 07:00 in Asia/Ho_Chi_Minh.
export const jobs = new Map([['45 23 * * *', 'nightly'], ['0 0 * * *', 'digest']]);
