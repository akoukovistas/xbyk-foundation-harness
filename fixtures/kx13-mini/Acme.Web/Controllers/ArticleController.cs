using CMS.DocumentEngine.Types.Acme;
using Kentico.Content.Web.Mvc.Routing;
using Kentico.PageBuilder.Web.Mvc.PageTemplates;
using Acme.Web.Controllers;

[assembly: RegisterPageTemplate("Acme.ArticleTemplate", "Article template")]
[assembly: RegisterPageRoute(Article.CLASS_NAME, typeof(ArticleController), ActionName = nameof(ArticleController.Index))]

namespace Acme.Web.Controllers
{
    public class ArticleController : Controller
    {
        public ActionResult Index() => View("~/Views/Article/Index.cshtml");

        [Route("api/articles/{id}")]
        public ActionResult Api(int id) => Json(id);
    }
}
