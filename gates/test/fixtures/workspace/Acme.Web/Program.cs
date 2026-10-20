using Kentico.Content.Web.Mvc.Routing;

var builder = WebApplication.CreateBuilder(args);

builder.Services.AddKentico();
builder.Services.Configure<UrlResolveOptions>(options => options.UseSSL = false);

var app = builder.Build();
app.UseKentico();
app.MapGet("/_harness/health", () => Results.Ok("ok"));
app.Run();
