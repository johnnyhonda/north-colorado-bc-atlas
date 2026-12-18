// CloudFront viewer-request function (cloudfront-js-2.0) for the S3 site: page addresses have no
// extension (/resorts, /forecast?r=steamboat), as Cloudflare's asset server allowed.
function handler(event) {
  var request = event.request;
  var uri = request.uri;
  if (uri.charAt(uri.length - 1) === '/') {
    request.uri = uri + 'index.html';
  } else if (uri.lastIndexOf('.') <= uri.lastIndexOf('/')) {
    request.uri = uri + '.html';
  }
  return request;
}
