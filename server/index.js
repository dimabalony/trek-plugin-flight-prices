const { definePlugin } = require('trek-plugin-sdk')
const flights = require('./flights')

module.exports = definePlugin(flights({ channel: 'out-trek', fetch }))
