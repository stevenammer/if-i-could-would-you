// Change only the idle connection lifetime of the two local test HTTP servers.
const http = require('node:http');
const listen = http.Server.prototype.listen;
http.Server.prototype.listen = function (...args) {
 this.keepAliveTimeout=60000;
 return listen.apply(this,args);
};
